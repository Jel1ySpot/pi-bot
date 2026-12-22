import { DatabaseSync, type SQLInputValue } from "node:sqlite"

// Adapt the synchronous subset used by Runtime, Chat and the inbox.
export class Database {
  private db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
  }
  exec(sql: string) {
    this.db.exec(sql)
  }
  query(sql: string) {
    return this.db.prepare(sql)
  }
  run(sql: string, args: SQLInputValue[] = []) {
    return this.query(sql).run(...args)
  }
  transaction<A extends unknown[], T>(fn: (...args: A) => T) {
    return (...args: A) => {
      this.exec("BEGIN")
      try {
        const result = fn(...args)
        this.exec("COMMIT")
        return result
      } catch (error) {
        this.exec("ROLLBACK")
        throw error
      }
    }
  }
  close() {
    this.db.close()
  }
}
