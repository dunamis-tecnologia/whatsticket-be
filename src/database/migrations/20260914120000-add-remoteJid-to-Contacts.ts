import { QueryInterface, DataTypes } from "sequelize";

// O WhatsApp passou a identificar contatos por LID (ex.: "9569321406659@lid"),
// que NAO e' um numero de telefone. O codigo antigo so guardava os digitos e
// remontava o destino como "<digitos>@s.whatsapp.net" na hora de enviar — um
// endereco inexistente, entao a mensagem ficava presa em PENDING.
// Guardamos o JID original para enviar exatamente para onde a conversa existe.
module.exports = {
  up: (queryInterface: QueryInterface) => {
    return queryInterface.addColumn("Contacts", "remoteJid", {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: null
    });
  },

  down: (queryInterface: QueryInterface) => {
    return queryInterface.removeColumn("Contacts", "remoteJid");
  }
};
