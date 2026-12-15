import { normaliseInstruction } from './client.ts'

export type NamedPerson = { id: string; name: string }
// A part of the day the user named; number is null when the part is left out of the album.
export type NamedPart = { label: string; number: number | null }

export type PreparedInstruction = {
  // What is sent: people as ids, everything else lowercased.
  text: string
  personIds: string[]
  // A name shared by several people; sending is blocked until the user writes an id or a full name.
  ambiguous: { word: string; ids: string[] }[]
  // Capitalised words that match no one, so they may be names the library doesn't know.
  unknownNames: string[]
}

// Surname particles mean nothing on their own, so past the first name they are not mapped alone.
const PARTICLES = new Set(['de', 'da', 'di', 'du', 'del', 'der', 'den', 'la', 'le', 'van', 'von', 'bin', 'al', 'el', 'y'])
// Names match next to digits and underscores too ("anna2", "anna_p"), so only letters bound them.
const LETTER = '[\\p{L}\\p{M}]'
const WORD = '[\\p{L}\\p{N}_]'
const ID = /^(P\d{1,6}|photo_\d{1,9})$/
const LETTER_FOLDS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' }
// Capitalised only because they open a sentence; any other capitalised word may be a name.
const COMMON_OPENERS = new Set(
  'a an the my our his her their its this that these those it i i\'d i\'m make makes create build put pick choose use only just mostly mainly include add keep skip leave drop no not and but or with without for from start end then also please let can could would should want need ok okay yes hi hello some all more less few lots best show give focus plan try do don\'t photos photo pictures album spreads spread one two three four five ten twenty thirty forty fifty about around at in on of to after before during'.split(
    ' ',
  ),
)

// Folds case, accents and apostrophe/hyphen variants, keeping where each folded unit came from.
function fold(text: string): { folded: string; origin: number[] } {
  let folded = ''
  const origin: number[] = []
  let at = 0
  for (const ch of text) {
    const f = ch
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[ßæœøłđðþı]/g, (c) => LETTER_FOLDS[c])
      .replace(/[‘’ʼ`´]/g, "'")
      .replace(/[‐-―]/g, '-')
    folded += f
    for (let i = 0; i < f.length; i++) origin.push(at)
    at += ch.length
  }
  origin.push(at)
  return { folded, origin }
}

const clean = (text: string) => text.normalize('NFKC').replace(/\p{Cf}/gu, '').trim()
const foldName = (name: string) => fold(clean(name)).folded
const tokens = (folded: string) => folded.split(/[\s-]+/).filter(Boolean)
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

type Alias = { tokens: string[]; ids: Set<string> }

// Full names first, then each part of a longer name ("anna" for "Anna Petrova").
function aliases(people: NamedPerson[]): Alias[] {
  const byKey = new Map<string, Alias>()
  const add = (parts: string[], id: string) => {
    const key = parts.join(' ')
    const alias = byKey.get(key) ?? { tokens: parts, ids: new Set<string>() }
    alias.ids.add(id)
    byKey.set(key, alias)
  }
  for (const p of people) {
    const parts = tokens(foldName(p.name))
    if (parts.length === 0) continue
    add(parts, p.id)
    if (parts.length > 1) {
      parts.forEach((part, i) => {
        if (part.length >= 2 && (i === 0 || !PARTICLES.has(part))) add([part], p.id)
      })
    }
  }
  return [...byKey.values()].sort((a, b) => b.tokens.join(' ').length - a.tokens.join(' ').length)
}

function aliasPattern(alias: Alias): RegExp {
  // "O'Brien" also matches "obrien" and "o brien"; "Mary Ann" also matches "maryann".
  const body = alias.tokens.map((t) => escape(t).replace(/'/g, "['\\s]?")).join("[\\s'-]*")
  return new RegExp(`(?<!${LETTER})${body}(?!${LETTER})`, 'gu')
}

function replacePartLabels(text: string, parts: NamedPart[]): string {
  let out = text
  for (const part of [...parts].sort((a, b) => b.label.length - a.label.length)) {
    const label = clean(part.label)
    if (!label) continue
    const pattern = new RegExp(`(?<!${LETTER})${escape(label)}(?!${LETTER})`, 'giu')
    out = out.replace(pattern, part.number === null ? 'skipped part' : `part ${part.number}`)
  }
  return out
}

export function prepareInstruction(input: string, people: NamedPerson[], parts: NamedPart[] = []): PreparedInstruction {
  const text = replacePartLabels(clean(input), parts)
  const { folded, origin } = fold(text)
  const taken = new Array<boolean>(folded.length).fill(false)
  const hits: { start: number; end: number; ids: string[]; word: string }[] = []

  for (const alias of aliases(people)) {
    for (const m of folded.matchAll(aliasPattern(alias))) {
      const start = m.index
      const end = start + m[0].length
      if (taken.slice(start, end).some(Boolean)) continue
      taken.fill(true, start, end)
      hits.push({ start, end, ids: [...alias.ids].sort(), word: text.slice(origin[start], origin[end]) })
    }
  }

  const ambiguous = hits.filter((h) => h.ids.length > 1).map((h) => ({ word: h.word, ids: h.ids }))
  let replaced = ''
  let at = 0
  for (const h of hits.sort((a, b) => a.start - b.start)) {
    const [from, to] = [origin[h.start], origin[h.end]]
    // Spaced off from digits and underscores so "anna2" can't become another id like "P12".
    const pad = (c: string | undefined) => (c && /[\p{N}_]/u.test(c) ? ' ' : '')
    const id = h.ids.length === 1 ? `${pad(text[from - 1])}${h.ids[0]}${pad(text[to])}` : h.word
    replaced += text.slice(at, from) + id
    at = to
  }
  replaced += text.slice(at)

  const known = new Set(people.map((p) => p.id))
  replaced = replaced.replace(new RegExp(`(?<!${WORD})p(\\d{1,6})(?!${WORD})`, 'gu'), (m, n) =>
    known.has(`P${n}`) ? `P${n}` : m,
  )

  const personIds = [...new Set(hits.filter((h) => h.ids.length === 1).map((h) => h.ids[0]))]
  for (const m of replaced.matchAll(/(?<![\p{L}\p{N}_])P\d{1,6}(?![\p{L}\p{N}_])/gu)) {
    if (!personIds.includes(m[0])) personIds.push(m[0])
  }

  return {
    text: normaliseInstruction(replaced),
    personIds,
    ambiguous,
    unknownNames: capitalisedWords(replaced),
  }
}

// Capitalised words other than ids, "I" and common sentence openers.
function capitalisedWords(text: string): string[] {
  const found: string[] = []
  for (const m of text.matchAll(/[\p{L}\p{N}_'’-]+/gu)) {
    const word = m[0].replace(/['’]s$/u, '')
    if (ID.test(word) || word === 'I' || !/\p{Lu}/u.test(word)) continue
    const before = text.slice(0, m.index).trimEnd()
    const opensSentence = before === '' || /[.!?:;\n]$/.test(before)
    if (opensSentence && COMMON_OPENERS.has(word.toLowerCase())) continue
    if (!found.includes(word)) found.push(word)
  }
  return found
}

// People chosen from the picker go first, as ids; the typed text says what the album should be like.
export function composeInstruction(pickedIds: string[], text: string): string {
  const ids = [...new Set(pickedIds.filter((id) => /^P\d{1,6}$/.test(id)))]
  return [ids.length ? `people: ${ids.join(', ')}.` : '', text].filter(Boolean).join(' ')
}
