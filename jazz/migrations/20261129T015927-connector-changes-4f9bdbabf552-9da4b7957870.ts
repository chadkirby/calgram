import { schema as s, migration as m } from "jazz-tools";

export default m.defineMigration({
  createTables: {
    "connectorChanges": true,
  },
  fromHash: "4f9bdbabf552",
  toHash: "9da4b7957870",
  from: {},
  to: {
  "connectorChanges": s.table({
    "at": s.string(),
    "app": s.string(),
    "clientId": s.string(),
    "summary": s.string(),
    "group": s.string(),
    "changes": s.json(),
    "undoneAt": s.string().optional(),
  }, {

  })
},
});
