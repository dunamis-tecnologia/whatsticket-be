import { getIO } from "../../libs/socket";
import Contact from "../../models/Contact";
import ContactCustomField from "../../models/ContactCustomField";
import { isNil } from "lodash";
interface ExtraInfo extends ContactCustomField {
  name: string;
  value: string;
}

interface Request {
  name: string;
  number: string;
  remoteJid?: string;
  isGroup: boolean;
  email?: string;
  profilePicUrl?: string;
  companyId: number;
  extraInfo?: ExtraInfo[];
  whatsappId?: number;
}

const CreateOrUpdateContactService = async ({
  name,
  number: rawNumber,
  remoteJid,
  profilePicUrl,
  isGroup,
  email = "",
  companyId,
  extraInfo = [],
  whatsappId
}: Request): Promise<Contact> => {
  const number = isGroup ? rawNumber : rawNumber.replace(/[^0-9]/g, "");

  const io = getIO();
  let contact: Contact | null;

  contact = await Contact.findOne({
    where: {
      number,
      companyId
    }
  });

  if (contact) {
    contact.update({ profilePicUrl });
    // Preenche o JID em contatos criados antes desta correcao.
    // Cuidado: mensagens enviadas por nos carregam o destino que NOS montamos.
    // Se ele for um "@s.whatsapp.net" remontado a partir de um LID, grava-lo
    // aqui apagaria a identidade real da conversa — e o proximo envio voltaria
    // a falhar. Um LID so pode ser substituido por outro LID.
    if (remoteJid && contact.remoteJid !== remoteJid) {
      const atualEhLid = String(contact.remoteJid || "").endsWith("@lid");
      const novoEhLid = remoteJid.endsWith("@lid");

      if (!atualEhLid || novoEhLid) {
        contact.update({ remoteJid });
      }
    }
    console.log(contact.whatsappId)
    if (isNil(contact.whatsappId === null)) {
      contact.update({
        whatsappId
      });
    }
    io.to(`company-${companyId}-mainchannel`).emit(`company-${companyId}-contact`, {
      action: "update",
      contact
    });
  } else {
    contact = await Contact.create({
      name,
      number,
      remoteJid,
      profilePicUrl,
      email,
      isGroup,
      extraInfo,
      companyId,
      whatsappId
    });

    io.to(`company-${companyId}-mainchannel`).emit(`company-${companyId}-contact`, {
      action: "create",
      contact
    });
  }

  return contact;
};

export default CreateOrUpdateContactService;
