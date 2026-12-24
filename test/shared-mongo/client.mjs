// The few calls the store makes of the driver (lib/tasks/mongo.ts), each a request to the test's database.
const call = async (db, collection, op, args) => {
  const response = await fetch(`${process.env.A6G_TEST_MONGO}/${process.env.A6G_TEST_MACHINE ?? "test"}`, {
    method: "POST",
    body: JSON.stringify({ db, collection, op, args }),
  });
  const { result, error } = await response.json();
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return result;
};
export class MongoClient {
  async connect() {}
  async close() {}
  db(db) {
    return {
      collection: (name) => {
        const to =
          (op) =>
          (...args) =>
            call(db, name, op, args);
        return {
          ...Object.fromEntries(
            ["findOne", "insertOne", "replaceOne", "findOneAndUpdate", "updateOne", "deleteOne", "deleteMany", "createIndex"].map((op) => [op, to(op)])
          ),
          find: (...args) => ({ toArray: () => call(db, name, "find", args) }),
        };
      },
    };
  }
}
