import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { deserialize, serialize, type Library } from '../shared/rooms.ts'

// Write only the library. In particular, no chat, reconnect tokens, votes,
// browser file paths, active streams or permissions go into the database.
export class RoomStore {
  private db?: DatabaseSync
  private file: string
  constructor(file = process.env.ROOM_DB || '.seans-data/rooms.db') {
    this.file = file
  }
  private open() {
    if (!this.db) {
      mkdirSync(dirname(this.file), {recursive: true, mode: 0o700})
      const db = new DatabaseSync(this.file)
      db.exec('CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, library TEXT NOT NULL)')
      this.db = db
    }
    return this.db
  }
  save(room: Library) {
    const id = room.id
    const data = serialize(room)
    this.open().prepare('INSERT OR REPLACE INTO rooms(id, library) VALUES (?, ?)').run(id, data)
  }
  load(id: string): Library | undefined {
    if (!this.db && !existsSync(this.file)) return
    const row = this.open().prepare('SELECT library FROM rooms WHERE id = ?').get(id)
    if (typeof row?.library !== 'string') return
    return deserialize(row.library)
  }
  close() {
    this.db?.close()
    this.db = undefined
  }
}
