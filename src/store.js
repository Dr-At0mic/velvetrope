import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Local history of reports and the maintainer's own decisions. */
export class Store {
  constructor(file) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS reports(repo TEXT, number INTEGER, revision TEXT, open INTEGER DEFAULT 1, updated TEXT, json TEXT, PRIMARY KEY(repo, number));
      CREATE TABLE IF NOT EXISTS decisions(repo TEXT, number INTEGER, decision TEXT, at TEXT, signals TEXT, PRIMARY KEY(repo, number));
      CREATE TABLE IF NOT EXISTS facts(repo TEXT, kind TEXT, json TEXT, PRIMARY KEY(repo, kind));`);
    this.rev = 1; // Grows with every write, so the dashboard can ask "anything new?" cheaply.
  }
  save(r) {
    this.rev++;
    this.db.prepare('INSERT INTO reports(repo,number,revision,open,updated,json) VALUES(?,?,?,1,?,?) ON CONFLICT DO UPDATE SET revision=excluded.revision,open=1,updated=excluded.updated,json=excluded.json')
      .run(r.repo.toLowerCase(), r.number, r.revision, new Date().toISOString(), JSON.stringify(r));
  }
  get(repo, number) {
    const r = this.db.prepare('SELECT json FROM reports WHERE repo=? AND number=?').get(repo.toLowerCase(), number);
    return r ? JSON.parse(r.json) : null;
  }
  list(repo) {
    return this.db.prepare(`SELECT r.json, d.decision FROM reports r LEFT JOIN decisions d USING(repo,number) WHERE r.open=1 ${repo ? 'AND r.repo=?' : ''}`)
      .all(...(repo ? [repo.toLowerCase()] : [])).map((r) => ({ ...JSON.parse(r.json), decision: r.decision || null }));
  }
  setFact(repo, kind, value) {
    this.rev++;
    this.db.prepare('INSERT INTO facts VALUES(?,?,?) ON CONFLICT DO UPDATE SET json=excluded.json').run(repo.toLowerCase(), kind, JSON.stringify(value));
  }
  fact(repo, kind) {
    const r = this.db.prepare('SELECT json FROM facts WHERE repo=? AND kind=?').get(repo.toLowerCase(), kind);
    return r ? JSON.parse(r.json) : null;
  }
  /** The open list as GitHub gave it, including PRs that were not read yet. */
  setQueue(repo, queue) { this.setFact(repo, 'queue', queue); }
  repos() {
    return this.db.prepare('SELECT DISTINCT json_extract(json, \'$.repo\') repo FROM reports ORDER BY 1').all().map((r) => r.repo);
  }
  /** PRs that left the queue stay stored (they still teach the model) but are hidden. */
  closeMissing(repo, openNumbers) {
    this.rev++;
    const set = new Set(openNumbers);
    for (const { number } of this.db.prepare('SELECT number FROM reports WHERE repo=? AND open=1').all(repo.toLowerCase()))
      if (!set.has(number)) this.db.prepare('UPDATE reports SET open=0 WHERE repo=? AND number=?').run(repo.toLowerCase(), number);
  }
  decide(repo, number, decision) {
    this.rev++;
    const r = this.get(repo, number);
    if (!r) throw new Error('No report for that pull request yet.');
    if (decision == null) this.db.prepare('DELETE FROM decisions WHERE repo=? AND number=?').run(repo.toLowerCase(), number);
    else this.db.prepare('INSERT INTO decisions VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET decision=excluded.decision,at=excluded.at,signals=excluded.signals')
      .run(repo.toLowerCase(), number, decision, new Date().toISOString(), JSON.stringify(r.signals));
  }
  decisions(repo) {
    return this.db.prepare('SELECT decision,signals FROM decisions WHERE repo=?').all(repo.toLowerCase()).map((d) => ({ decision: d.decision, signals: JSON.parse(d.signals) }));
  }
  close() { this.db.close(); }
}
