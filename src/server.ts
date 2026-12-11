import gracefulShutdown from "http-graceful-shutdown";
import app from "./app";
import "./bootstrap";
import { initIO } from "./libs/socket";
import { logger } from "./utils/logger";
import { StartAllWhatsAppsSessions } from "./services/WbotServices/StartAllWhatsAppsSessions";
import Company from "./models/Company";
import { startQueueProcess } from "./queues";
import { TransferTicketQueue } from "./wbotTransferTicketQueue";
import cron from "node-cron";
import Whatsapp from "./models/Whatsapp";
import { StartWhatsAppSession } from "./services/WbotServices/StartWhatsAppSession";
import { Op } from "sequelize";

const server = app.listen(process.env.PORT, async () => {
  const companies = await Company.findAll();
  const allPromises: any[] = [];
  companies.map(async c => {
    const promise = StartAllWhatsAppsSessions(c.id);
    allPromises.push(promise);
  });

  Promise.all(allPromises).then(() => {
    startQueueProcess();
  });
  logger.info(`Server started on port: ${process.env.PORT}`);
});

cron.schedule("* * * * *", async () => {

  try {
    // console.log("Running a job at 01:00 at America/Sao_Paulo timezone")
    logger.info(`Serviço de transferencia de tickets iniciado`);

    await TransferTicketQueue();
  }
  catch (error) {
    logger.error(error);
  }

});

// Watchdog: rede de seguranca contra sessao congelada.
// Uma conexao em OPENING ha mais de 3 min nao esta "abrindo": travou. Sem isto a
// sessao ficou 21h fora do ar em silencio. Reinicia e loga para ficar visivel.
const WATCHDOG_OPENING_MIN = 3;
cron.schedule("* * * * *", async () => {
  try {
    const limite = new Date(Date.now() - WATCHDOG_OPENING_MIN * 60_000);
    const presas = await Whatsapp.findAll({
      where: { status: "OPENING", updatedAt: { [Op.lt]: limite } }
    });
    for (const w of presas) {
      logger.warn(
        `Watchdog: conexao "${w.name}" (id ${w.id}) presa em OPENING desde ${w.updatedAt.toISOString()}; reiniciando sessao.`
      );
      await StartWhatsAppSession(w, w.companyId);
    }
  } catch (error) {
    logger.error(error);
  }
});

initIO(server);
gracefulShutdown(server);
