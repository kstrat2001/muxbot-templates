#!/usr/bin/env node
// Validates the template registry against Mux Bot's template schema
// (SCHEMA.md): templates.json, then each template's PLAYBOOK.md and
// .darkmux/preview.json at its pinned commit, fetched from raw GitHub.
// No dependencies. Exits non-zero on any problem, naming the file, the
// key path and, for an unknown key, the closest valid one.
//
//   node scripts/validate.mjs                 the registry and every template
//   node scripts/validate.mjs --template DIR  one template checkout on disk

import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

export const SCHEMA = 4
// The oldest schema a file here may still follow (Mux Bot reads it).
export const OLDEST = 2

const CREW = ['coder', 'reviewer', 'evalRunner', 'researcher']
const FIRST_RUN_PLACEHOLDERS = ['name', 'purpose', 'feel']
const VIEWPORTS = ['desktop', 'phone']
// Preview pictures: in this repo, never in the template (its files are
// copied into every new project).
const PREVIEW_MAX_BYTES = 400 * 1024

const LIST_KEYS = { schema: true, templates: true }
const ENTRY_KEYS = { id: true, repo: true, ref: true, title: true, icon: true, summary: false }
// Retired playbook keys: the bot's look is the user's choice (SCHEMA.md).
const RETIRED_PLAYBOOK_KEYS = ['animal', 'colors']
const PLAYBOOK_KEYS = { schema: true, title: true, icon: true, pitch: true, crew: false,
  page_file: false, pages: false, viewports: false, previews: false, team: false }
// darkmux's preview recipe (its client_preview reader): an unknown key is
// refused there, and a template has no checkout for env_from_source.
const RECIPE_VERSION = '1.0'
const PREVIEW_KEYS = { schema_version: true, command: true, env: false, ready: false, install: false }

/** Edit distance, for "did you mean". */
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}

export function closest(key, known) {
  return [...known].sort((x, y) => distance(key, x) - distance(key, y))[0]
}

class Report {
  constructor() { this.problems = [] }
  add(file, keyPath, problem) { this.problems.push(`${file}: ${keyPath}: ${problem}`) }
  get ok() { return this.problems.length === 0 }
}

function checkKeys(report, file, prefix, object, keys) {
  for (const key of Object.keys(object)) {
    if (!(key in keys)) report.add(file, `${prefix}${key}`, `unknown key (closest valid key: ${closest(key, Object.keys(keys))})`)
  }
  for (const [key, required] of Object.entries(keys)) {
    if (required && !(key in object)) report.add(file, `${prefix}${key}`, 'missing (required)')
  }
}

function checkSchema(report, file, keyPath, value) {
  if (value === undefined) return // reported as missing
  if (!(Number.isInteger(value) && value >= OLDEST && value <= SCHEMA)) {
    const newer = Number.isInteger(value) && value > SCHEMA
    report.add(file, keyPath, newer
      ? `schema ${value} is newer than this validator's (${SCHEMA}); update the validator`
      : `must be ${OLDEST} to ${SCHEMA}`)
  }
}

const isString = (v) => typeof v === 'string' && v.length > 0

// ─── templates.json ──────────────────────────────────────────────────────

export function validateList(report, text, file = 'templates.json') {
  let list
  try { list = JSON.parse(text) } catch (e) { report.add(file, '(file)', `not valid JSON: ${e.message}`); return [] }
  if (typeof list !== 'object' || list === null || Array.isArray(list)) { report.add(file, '(file)', 'must be a JSON object'); return [] }
  checkKeys(report, file, '', list, LIST_KEYS)
  checkSchema(report, file, 'schema', list.schema)
  if (!Array.isArray(list.templates)) { report.add(file, 'templates', 'must be an array'); return [] }
  const ids = new Set()
  list.templates.forEach((entry, i) => {
    const at = `templates[${i}].`
    if (typeof entry !== 'object' || entry === null) { report.add(file, `templates[${i}]`, 'must be an object'); return }
    checkKeys(report, file, at, entry, ENTRY_KEYS)
    if (entry.id !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(entry.id)) report.add(file, `${at}id`, 'lowercase letters, digits and dashes')
    if (ids.has(entry.id)) report.add(file, `${at}id`, `duplicate id ${entry.id}`)
    ids.add(entry.id)
    if (entry.repo !== undefined && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(entry.repo)) report.add(file, `${at}repo`, 'must be owner/name')
    if (entry.ref !== undefined && !/^[0-9a-f]{40}$/.test(entry.ref)) report.add(file, `${at}ref`, 'must be a full 40-character commit SHA (pinned, never a branch or tag)')
    for (const key of ['title', 'icon']) if (key in entry && !isString(entry[key])) report.add(file, `${at}${key}`, 'must be a non-empty string')
    if ('summary' in entry && !isString(entry.summary)) report.add(file, `${at}summary`, 'must be a non-empty string')
  })
  return list.templates
}

// ─── PLAYBOOK.md ─────────────────────────────────────────────────────────

export function validatePlaybook(report, text, file = 'PLAYBOOK.md') {
  const header = {}
  const sections = []
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) { sections.push({ heading: line.slice(3).trim(), body: [] }); continue }
    if (sections.length) { sections.at(-1).body.push(line); continue }
    // A header key is a lowercase word, a colon, then the value; prose is ignored.
    const m = /^([a-z_]+):\s*(.*)$/.exec(line)
    if (m) {
      if (m[1] in header) report.add(file, m[1], 'given twice')
      header[m[1]] = m[2].trim()
    }
  }
  for (const key of RETIRED_PLAYBOOK_KEYS) {
    if (key in header) report.add(file, key, "retired: a bot's look is the user's choice, so remove it")
  }
  checkKeys(report, file, '', Object.fromEntries(Object.entries(header).filter(([k]) => !RETIRED_PLAYBOOK_KEYS.includes(k))), PLAYBOOK_KEYS)
  const schema = /^\d+$/.test(header.schema ?? '') ? Number(header.schema) : header.schema
  if ('schema' in header) checkSchema(report, file, 'schema', schema)
  const previews = []
  if ('previews' in header) {
    if (schema < 3) report.add(file, 'previews', 'arrived with schema 3')
    else previews.push(...viewportList(report, file, 'previews', header.previews))
  }
  if ('team' in header) {
    if (schema < 4) report.add(file, 'team', 'arrived with schema 4')
    else if (!TEAM_PATH.test(header.team ?? '')) report.add(file, 'team', 'must be a path on the project\'s server, such as /api/team')
  }
  for (const key of ['page_file', 'pages', 'viewports']) {
    if (key in header && !header[key]) report.add(file, key, 'empty')
  }
  if (header.viewports) {
    for (const v of header.viewports.split(',').map((x) => x.trim())) {
      if (!['desktop', 'tablet', 'phone'].includes(v)) report.add(file, 'viewports', `${v} is not a viewport (closest: ${closest(v, ['desktop', 'tablet', 'phone'])})`)
    }
  }
  if (header.pages) {
    for (const page of header.pages.split(',').map((x) => x.trim())) if (!page.startsWith('/')) report.add(file, 'pages', `${page} must start with /`)
  }
  for (const key of ['title', 'icon', 'pitch']) if (key in header && !header[key]) report.add(file, key, 'empty')
  if (header.crew) {
    for (const c of header.crew.split(',').map((x) => x.trim())) {
      if (!CREW.includes(c)) report.add(file, 'crew', `${c} is not a crew role (closest: ${closest(c, CREW)})`)
    }
  }
  const body = (s) => s.body.join('\n').trim()
  const questions = sections.find((s) => s.heading === 'Questions')
  let choices = []
  if (!questions) report.add(file, '## Questions', 'missing (required)')
  else if (!questions.body.some((l) => /^\s*[-*] \S/.test(l))) report.add(file, '## Questions', 'needs at least one "- " question')
  else if (schema >= 3) choices = readChoices(report, file, questions.body)
  const placeholders = [...FIRST_RUN_PLACEHOLDERS, ...choices.map((c) => c.key)]
  const persona = sections.find((s) => s.heading === 'Persona')
  if (!persona) report.add(file, '## Persona', 'missing (required)')
  else if (!body(persona)) report.add(file, '## Persona', 'empty')
  const firstRun = sections.filter((s) => s.heading === 'First run')
  if (firstRun.length > 1) report.add(file, '## First run', 'given twice')
  for (const s of firstRun) {
    if (!body(s)) report.add(file, '## First run', 'empty (leave the section out instead)')
    for (const m of body(s).matchAll(/\{([^}]*)\}/g)) {
      if (!placeholders.includes(m[1])) report.add(file, '## First run', `unknown placeholder {${m[1]}} (closest: {${closest(m[1], placeholders)}})`)
    }
  }
  const skills = sections.filter((s) => s.heading.startsWith('Skill:'))
  if (skills.length === 0) report.add(file, '## Skill:', 'at least one skill section is required')
  for (const s of skills) {
    const name = s.heading.slice('Skill:'.length).trim()
    if (!name) report.add(file, `## ${s.heading}`, 'a skill needs a name')
    else if (!body(s)) report.add(file, `## Skill: ${name}`, 'empty')
  }
  return { previews, choices, team: 'team' in header }
}

function viewportList(report, file, keyPath, value) {
  const words = value.split(',').map((x) => x.trim()).filter(Boolean)
  if (words.length === 0) report.add(file, keyPath, 'empty')
  for (const w of words) if (!VIEWPORTS.includes(w)) report.add(file, keyPath, `${w} is not a preview viewport (closest: ${closest(w, VIEWPORTS)})`)
  if (new Set(words).size !== words.length) report.add(file, keyPath, 'a viewport given twice')
  return words.filter((w) => VIEWPORTS.includes(w))
}

const isId = (v) => /^[a-z0-9][a-z0-9-]*$/.test(v)

/** Schema 3 choice questions: a "- " question at the start of its line,
 * with indented `key:`, optional `previews:` and `- id: Title. Detail.` lines. */
export function readChoices(report, file, lines) {
  const items = []
  for (const raw of lines) {
    if (!raw.trim()) continue
    const line = raw.trim()
    const indented = /^\s/.test(raw)
    const bullet = /^[-*] /.test(line)
    if (!indented && bullet) items.push({ text: line.slice(2).trim(), key: undefined, previews: [], options: [] })
    else if (indented && items.length && line.startsWith('key:')) items.at(-1).key = line.slice(4).trim()
    else if (indented && items.length && line.startsWith('previews:')) items.at(-1).previews = viewportList(report, file, `## Questions "${items.at(-1).text}" previews`, line.slice(9))
    else if (indented && items.length && bullet) {
      const m = /^([^:]+):\s*(.+)$/.exec(line.slice(2))
      const at = `## Questions "${items.at(-1).text}"`
      if (!m || !isId(m[1].trim())) report.add(file, at, `a choice is "- id: Title. What it fits." (got "${line}")`)
      else items.at(-1).options.push({ id: m[1].trim(), title: m[2].split('. ')[0] })
    }
  }
  const choices = []
  for (const item of items) {
    if (!item.options.length && item.key === undefined && !item.previews.length) continue
    const at = `## Questions "${item.text}"`
    if (!item.key || !isId(item.key)) report.add(file, at, 'a choice question needs "key: <lowercase-key>"')
    else if (FIRST_RUN_PLACEHOLDERS.includes(item.key) || choices.some((c) => c.key === item.key)) report.add(file, at, `key ${item.key} is already taken`)
    if (item.options.length < 2) report.add(file, at, 'a choice question needs at least two choices')
    if (new Set(item.options.map((o) => o.id)).size !== item.options.length) report.add(file, at, 'a choice id given twice')
    choices.push(item)
  }
  return choices
}

/** The pictures a template's playbook asks for, here in previews/<id>/. */
export async function checkPreviewImages(report, root, id, { previews, choices }) {
  const wanted = previews.map((v) => `${v}.jpg`)
  for (const c of choices) for (const o of c.options) for (const v of c.previews) wanted.push(`${o.id}-${v}.jpg`)
  for (const name of wanted) {
    const rel = `previews/${id}/${name}`
    try {
      const { size } = await stat(path.join(root, rel))
      if (size > PREVIEW_MAX_BYTES) report.add(rel, '(file)', `${Math.round(size / 1024)} KB, over ${PREVIEW_MAX_BYTES / 1024} KB`)
      const head = await readFile(path.join(root, rel))
      if (!(head[0] === 0xff && head[1] === 0xd8)) report.add(rel, '(file)', 'not a JPEG')
    } catch {
      report.add(rel, '(file)', `missing: the playbook of ${id} asks for this picture`)
    }
  }
}

// ─── .darkmux/roles (TEAM.md) ────────────────────────────────────────────

// One or more plain segments: never `//host`, `/` alone, an empty or `..` segment.
const TEAM_PATH = /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/
const ROLE_KEYS = { schema_version: false, id: true, description: false, extends: true }
const ROLE_BASE = 'advisor'
const ROLE_ID = /^[a-z0-9_-]+$/

export function validateRole(report, text, file, id) {
  let r
  try { r = JSON.parse(text) } catch (e) { report.add(file, '(file)', `not valid JSON: ${e.message}`); return }
  if (typeof r !== 'object' || r === null || Array.isArray(r)) { report.add(file, '(file)', 'must be a JSON object'); return }
  checkKeys(report, file, '', r, ROLE_KEYS)
  if (!ROLE_ID.test(id)) report.add(file, '(file)', 'a role id is lowercase letters, digits, - and _')
  if ('id' in r && r.id !== id) report.add(file, 'id', `must be "${id}", the file's name`)
  if ('schema_version' in r && r.schema_version !== '1.0') report.add(file, 'schema_version', 'must be "1.0"')
  if ('extends' in r && r.extends !== ROLE_BASE) report.add(file, 'extends', `must be "${ROLE_BASE}": a team's bot has no tools and answers only from its message`)
}

export async function checkRoles(report, dir) {
  const rolesDir = path.join(dir, '.darkmux/roles')
  let names
  try { names = await readdir(rolesDir) } catch { report.add('.darkmux/roles', '(folder)', 'a team needs its roles here'); return }
  const ids = names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5))
  if (ids.length === 0) report.add('.darkmux/roles', '(folder)', 'a team needs at least one role')
  for (const id of ids) {
    validateRole(report, await readFile(path.join(rolesDir, `${id}.json`), 'utf8'), `.darkmux/roles/${id}.json`, id)
    if (!names.includes(`${id}.md`)) report.add(`.darkmux/roles/${id}.md`, '(file)', 'missing: the role\'s prompt')
  }
}

// ─── .darkmux/preview.json ───────────────────────────────────────────────

export function validatePreview(report, text, file = '.darkmux/preview.json') {
  let p
  try { p = JSON.parse(text) } catch (e) { report.add(file, '(file)', `not valid JSON: ${e.message}`); return }
  if (typeof p !== 'object' || p === null || Array.isArray(p)) { report.add(file, '(file)', 'must be a JSON object'); return }
  checkKeys(report, file, '', p, PREVIEW_KEYS)
  if ('schema_version' in p && p.schema_version !== RECIPE_VERSION) report.add(file, 'schema_version', `must be "${RECIPE_VERSION}" (darkmux's recipe format)`)
  if ('env' in p && p.env && typeof p.env === 'object' && p.env.HOST && p.env.HOST !== '0.0.0.0') {
    report.add(file, 'env.HOST', 'must be 0.0.0.0: darkmux runs previews in a container and publishes the ports on 127.0.0.1')
  }
  if ('command' in p && !isString(p.command)) report.add(file, 'command', 'must be a non-empty string')
  if ('env' in p) {
    if (typeof p.env !== 'object' || p.env === null || Array.isArray(p.env)) report.add(file, 'env', 'must be an object')
    else for (const [k, v] of Object.entries(p.env)) if (typeof v !== 'string') report.add(file, `env.${k}`, 'must be a string')
  }
  if ('ready' in p) {
    if (typeof p.ready !== 'object' || p.ready === null) report.add(file, 'ready', 'must be an object')
    else {
      checkKeys(report, file, 'ready.', p.ready, { http: false })
      if ('http' in p.ready && !(isString(p.ready.http) && p.ready.http.startsWith('/'))) report.add(file, 'ready.http', 'must be a path starting with /')
    }
  }
  if ('install' in p) {
    if (typeof p.install !== 'object' || p.install === null) report.add(file, 'install', 'must be an object')
    else {
      checkKeys(report, file, 'install.', p.install, { command: true, unless_exists: false })
      if ('command' in p.install && !isString(p.install.command)) report.add(file, 'install.command', 'must be a non-empty string')
    }
  }
  const plainPath = (v) => isString(v) && !v.startsWith('/') && !v.split('/').includes('..')
  if (p.install?.unless_exists !== undefined && !plainPath(p.install.unless_exists)) report.add(file, 'install.unless_exists', 'must be a plain relative path')
}

// ─── Running it ──────────────────────────────────────────────────────────

async function fetchText(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

async function validateTemplateAt(report, entry, root) {
  const base = `https://raw.githubusercontent.com/${entry.repo}/${entry.ref}`
  for (const [name, check] of [['PLAYBOOK.md', validatePlaybook], ['.darkmux/preview.json', validatePreview]]) {
    const file = `${entry.repo}@${entry.ref.slice(0, 7)}:${name}`
    try {
      const found = check(report, await fetchText(`${base}/${name}`), file)
      if (name === 'PLAYBOOK.md' && found) await checkPreviewImages(report, root, entry.id, found)
    } catch (e) {
      report.add(file, '(file)', `could not be fetched (${e.message})`)
    }
  }
}

async function main(argv) {
  const report = new Report()
  const at = argv.indexOf('--template')
  if (at >= 0) {
    const dir = argv[at + 1]
    const found = validatePlaybook(report, await readFile(path.join(dir, 'PLAYBOOK.md'), 'utf8'))
    if (found?.team) await checkRoles(report, dir)
    validatePreview(report, await readFile(path.join(dir, '.darkmux/preview.json'), 'utf8'))
  } else {
    const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..')
    const entries = validateList(report, await readFile(path.join(root, 'templates.json'), 'utf8'))
    for (const entry of entries) {
      if (entry?.repo && /^[0-9a-f]{40}$/.test(entry.ref ?? '')) await validateTemplateAt(report, entry, root)
    }
    if (report.ok) console.log(`templates.json: ${entries.length} template(s): ${entries.map((e) => `${e.id} (${e.repo}@${e.ref.slice(0, 7)})`).join(', ')}`)
  }
  if (!report.ok) {
    for (const p of report.problems) console.error(p)
    console.error(`${report.problems.length} problem(s)`)
    process.exit(1)
  }
  console.log('valid')
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main(process.argv.slice(2))
}
