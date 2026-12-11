import Contact from "../models/Contact";

/**
 * Destino correto para enviar a um contato.
 *
 * O WhatsApp passou a identificar contatos por LID (ex.: "9569321406659@lid"),
 * que nao e' um numero de telefone. Remontar `<digitos>@s.whatsapp.net` a partir
 * de um LID produz um endereco inexistente: o Baileys aceita o envio sem erro,
 * mas a mensagem fica presa em PENDING e nunca e' entregue.
 *
 * Quando conhecemos o JID original da conversa, ele e' a fonte de verdade.
 * O formato antigo continua valendo para contatos criados manualmente, que so
 * tem o numero.
 */
const getJid = (contact: Contact | any, isGroup?: boolean): string => {
  if (contact?.remoteJid) {
    return contact.remoteJid;
  }

  const group = typeof isGroup === "boolean" ? isGroup : !!contact?.isGroup;
  return `${contact?.number}@${group ? "g.us" : "s.whatsapp.net"}`;
};

export default getJid;
