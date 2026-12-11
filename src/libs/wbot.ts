// @ts-nocheck
import * as Sentry from "@sentry/node";
import makeWASocket, {
  WASocket,
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  makeInMemoryStore,
  isJidBroadcast,
  CacheStore
} from "@whiskeysockets/baileys";
import makeWALegacySocket from "@whiskeysockets/baileys";
import P from "pino";

import Whatsapp from "../models/Whatsapp";
import { logger } from "../utils/logger";
import MAIN_LOGGER from "@whiskeysockets/baileys/lib/Utils/logger";
import authState from "../helpers/authState";
import { Boom } from "@hapi/boom";
import AppError from "../errors/AppError";
import { getIO } from "./socket";
import { Store } from "./store";
import { StartWhatsAppSession } from "../services/WbotServices/StartWhatsAppSession";
import DeleteBaileysService from "../services/BaileysServices/DeleteBaileysService";
import NodeCache from 'node-cache';

const loggerBaileys = MAIN_LOGGER.child({});
loggerBaileys.level = "error";

type Session = WASocket & {
  id?: number;
  store?: Store;
};

const sessions: Session[] = [];

const retriesQrCodeMap = new Map<number, number>();

// Um socket que fechou precisa ter os listeners desligados e o ws encerrado.
// Sem isso o socket antigo continua vivo e cada "close" dele agenda mais uma
// reconexao — o que produz sockets concorrentes e o stream error
// `conflict: replaced`, em avalanche.
// `ws.close()` e `logout()` do Baileys sao ASYNC: um try/catch sincrono nao
// captura a rejeicao deles. Um fechamento anormal (codigo 1006) rejeitava sem
// handler, virava UnhandledPromiseRejection e interrompia a cadeia de reconexao.
const destroySocket = (sock: Session | null): void => {
  if (!sock) return;
  try {
    sock.ev.removeAllListeners();
  } catch (err) {
    // um socket ja descartado pode nao expor mais o emitter
  }
  const ws: any = sock.ws;
  if (ws && !ws.isClosed && !ws.isClosing) {
    Promise.resolve()
      .then(() => ws.close())
      .catch((err: unknown) =>
        logger.debug(`ws.close ignorado (fechamento anormal): ${String(err)}`)
      );
  }
};

// Garante no maximo uma reconexao pendente por conexao.
const reconnectTimers = new Map<number, NodeJS.Timeout>();

const scheduleReconnect = (
  whatsapp: Whatsapp,
  companyId: number,
  delay = 2000
): void => {
  const pending = reconnectTimers.get(whatsapp.id);
  if (pending) clearTimeout(pending);

  const timer = setTimeout(() => {
    reconnectTimers.delete(whatsapp.id);
    StartWhatsAppSession(whatsapp, companyId);
  }, delay);

  reconnectTimers.set(whatsapp.id, timer);
};

export const getWbot = (whatsappId: number): Session => {
  const sessionIndex = sessions.findIndex(s => s.id === whatsappId);

  if (sessionIndex === -1) {
    throw new AppError("ERR_WAPP_NOT_INITIALIZED");
  }
  return sessions[sessionIndex];
};

export const removeWbot = async (
  whatsappId: number,
  isLogout = true
): Promise<void> => {
  try {
    const sessionIndex = sessions.findIndex(s => s.id === whatsappId);
    if (sessionIndex !== -1) {
      const session = sessions[sessionIndex];

      if (isLogout) {
        try {
          await session.logout();
        } catch (err) {
          logger.error(err);
        }
      }

      // Sempre encerra o socket: antes, com isLogout=false ele apenas saia da
      // lista e seguia recebendo eventos.
      destroySocket(session);
      sessions.splice(sessionIndex, 1);
    }
  } catch (err) {
    logger.error(err);
  }
};

// Se a sessao nao abrir nesse prazo, desistimos e reagendamos. Antes, um socket
// que fechasse antes de abrir deixava a Promise pendente para sempre: o
// `await initWASocket(...)` travava e o status ficava preso em OPENING.
const TEMPO_LIMITE_ABERTURA = 90_000;

export const initWASocket = async (whatsapp: Whatsapp): Promise<Session> => {
  return new Promise(async (resolveOriginal, rejectOriginal) => {
    let finalizado = false;

    const limite = setTimeout(() => {
      if (finalizado) return;
      finalizado = true;
      logger.warn(`Sessao ${whatsapp.name} nao abriu em ${TEMPO_LIMITE_ABERTURA / 1000}s; reagendando.`);
      rejectOriginal(new Error("ERR_WAPP_OPEN_TIMEOUT"));
      scheduleReconnect(whatsapp, whatsapp.companyId, 5000);
    }, TEMPO_LIMITE_ABERTURA);

    const resolve = (v: Session) => {
      if (finalizado) return;
      finalizado = true;
      clearTimeout(limite);
      resolveOriginal(v);
    };
    const reject = (e: unknown) => {
      if (finalizado) return;
      finalizado = true;
      clearTimeout(limite);
      rejectOriginal(e);
    };

    try {
      (async () => {
        const io = getIO();

        const whatsappUpdate = await Whatsapp.findOne({
          where: { id: whatsapp.id }
        });

        if (!whatsappUpdate) return;

        const { id, name, provider } = whatsappUpdate;

        const { version, isLatest } = await fetchLatestBaileysVersion();
        const isLegacy = provider === "stable" ? true : false;

        logger.info(`using WA v${version.join(".")}, isLatest: ${isLatest}`);
        logger.info(`isLegacy: ${isLegacy}`);
        logger.info(`Starting session ${name}`);
        let retriesQrCode = 0;

        let wsocket: Session = null;

        // Encerra qualquer socket anterior desta conexao antes de abrir outro:
        // dois sockets vivos com as mesmas credenciais geram `conflict: replaced`.
        const staleIndex = sessions.findIndex(s => s.id === whatsapp.id);
        if (staleIndex !== -1) {
          logger.info(`Encerrando socket anterior da sessao ${name}`);
          destroySocket(sessions[staleIndex]);
          sessions.splice(staleIndex, 1);
        }

        const store = makeInMemoryStore({
          logger: loggerBaileys
        });

        const { state, saveState } = await authState(whatsapp);

        const msgRetryCounterCache = new NodeCache();
        const userDevicesCache: CacheStore = new NodeCache();

        wsocket = makeWASocket({
          logger: loggerBaileys,
          printQRInTerminal: false,
          browser: Browsers.appropriate("Desktop"),
          auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger),
          },
          version,
          // defaultQueryTimeoutMs: 60000,
          // retryRequestDelayMs: 250,
          // keepAliveIntervalMs: 1000 * 60 * 10 * 3,
          msgRetryCounterCache,
          shouldIgnoreJid: jid => isJidBroadcast(jid),
        });

        // wsocket = makeWASocket({
        //   version,
        //   logger: loggerBaileys,
        //   printQRInTerminal: false,
        //   auth: state as AuthenticationState,
        //   generateHighQualityLinkPreview: false,
        //   shouldIgnoreJid: jid => isJidBroadcast(jid),
        //   browser: ["Chat", "Chrome", "10.15.7"],
        //   patchMessageBeforeSending: (message) => {
        //     const requiresPatch = !!(
        //       message.buttonsMessage ||
        //       // || message.templateMessage
        //       message.listMessage
        //     );
        //     if (requiresPatch) {
        //       message = {
        //         viewOnceMessage: {
        //           message: {
        //             messageContextInfo: {
        //               deviceListMetadataVersion: 2,
        //               deviceListMetadata: {},
        //             },
        //             ...message,
        //           },
        //         },
        //       };
        //     }

        //     return message;
        //   },
        // })

        wsocket.ev.on(
          "connection.update",
          async ({ connection, lastDisconnect, qr }) => {
            const motivo = (lastDisconnect?.error as Boom)?.output?.statusCode;
            logger.info(
              `Socket ${name} Connection Update: ${connection || "-"}` +
                (motivo ? ` (statusCode ${motivo})` : "") +
                (lastDisconnect?.error && !motivo ? ` (${lastDisconnect.error.message})` : "")
            );

            if (connection === "close") {
              const statusCode = motivo;

              // Este socket acabou: desliga os listeners dele ANTES de decidir
              // o que fazer, senao ele continua reagindo a eventos e agendando
              // reconexoes por conta propria.
              destroySocket(wsocket);
              await removeWbot(id, false);

              const emitSession = () =>
                io
                  .to(`company-${whatsapp.companyId}-mainchannel`)
                  .emit(`company-${whatsapp.companyId}-whatsappSession`, {
                    action: "update",
                    session: whatsapp
                  });

              if (statusCode === 403) {
                await whatsapp.update({ status: "PENDING", session: "" });
                await DeleteBaileysService(whatsapp.id);
                emitSession();
                return;
              }

              if (statusCode === DisconnectReason.loggedOut) {
                await whatsapp.update({ status: "PENDING", session: "" });
                await DeleteBaileysService(whatsapp.id);
                emitSession();
                scheduleReconnect(whatsapp, whatsapp.companyId);
                return;
              }

              // Outro dispositivo assumiu a sessao. Reconectar aqui apenas
              // devolve o conflito; quem tem de decidir e' o usuario.
              if (statusCode === DisconnectReason.connectionReplaced) {
                logger.warn(
                  `Sessao ${name} foi substituida por outro dispositivo; nao vou reconectar.`
                );
                await whatsapp.update({ status: "DISCONNECTED" });
                emitSession();
                return;
              }

              scheduleReconnect(whatsapp, whatsapp.companyId);
            }

            if (connection === "open") {
              await whatsapp.update({
                status: "CONNECTED",
                qrcode: "",
                retries: 0
              });

              io.to(`company-${whatsapp.companyId}-mainchannel`).emit(`company-${whatsapp.companyId}-whatsappSession`, {
                action: "update",
                session: whatsapp
              });

              wsocket.id = whatsapp.id;
              const sessionIndex = sessions.findIndex(
                s => s.id === whatsapp.id
              );
              if (sessionIndex === -1) {
                sessions.push(wsocket);
              } else {
                // mantem a lista apontando para o socket que esta de fato aberto
                sessions[sessionIndex] = wsocket;
              }

              resolve(wsocket);
            }

            if (qr !== undefined) {
              if (retriesQrCodeMap.get(id) && retriesQrCodeMap.get(id) >= 3) {
                await whatsappUpdate.update({
                  status: "DISCONNECTED",
                  qrcode: ""
                });
                await DeleteBaileysService(whatsappUpdate.id);
                io.to(`company-${whatsapp.companyId}-mainchannel`).emit("whatsappSession", {
                  action: "update",
                  session: whatsappUpdate
                });
                wsocket.ev.removeAllListeners("connection.update");
                wsocket.ws.close();
                wsocket = null;
                retriesQrCodeMap.delete(id);
              } else {
                logger.info(`Session QRCode Generate ${name}`);
                retriesQrCodeMap.set(id, (retriesQrCode += 1));

                await whatsapp.update({
                  qrcode: qr,
                  status: "qrcode",
                  retries: 0
                });
                const sessionIndex = sessions.findIndex(
                  s => s.id === whatsapp.id
                );

                if (sessionIndex === -1) {
                  wsocket.id = whatsapp.id;
                  sessions.push(wsocket);
                }

                io.to(`company-${whatsapp.companyId}-mainchannel`).emit(`company-${whatsapp.companyId}-whatsappSession`, {
                  action: "update",
                  session: whatsapp
                });
              }
            }
          }
        );
        wsocket.ev.on("creds.update", saveState);

        store.bind(wsocket.ev);
      })();
    } catch (error) {
      Sentry.captureException(error);
      console.log(error);
      reject(error);
    }
  });
};
