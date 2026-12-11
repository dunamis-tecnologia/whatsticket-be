// @ts-nocheck
import { QueryInterface } from "sequelize";

module.exports = {
  // Recria a constraint incluindo whatsappId.
  // Originalmente isto era `return removeConstraint(...), addConstraint(...)`:
  // o operador virgula fazia o remove nao ser aguardado, e o add falhava com
  // "relation contactid_companyid_unique already exists".
  up: async (queryInterface: QueryInterface) => {
    await queryInterface.removeConstraint(
      "Tickets",
      "contactid_companyid_unique"
    );
    await queryInterface.addConstraint("Tickets", {
      fields: ["contactId", "companyId", "whatsappId"],
      type: "unique",
      name: "contactid_companyid_unique"
    });
  },

  down: (queryInterface: QueryInterface) => {
    return queryInterface.removeConstraint(
      "Tickets",
      "contactid_companyid_unique"
    );
  }
};
