import { describe, expect, it } from 'vitest'
import { composeInstruction, prepareInstruction } from './instruction.ts'

const people = [
  { id: 'P3', name: 'Grandma' },
  { id: 'P4', name: 'Anna Petrova' },
  { id: 'P5', name: 'Žygimantas' },
  { id: 'P6', name: 'Anne-Marie O’Brien' },
  { id: 'P7', name: 'Tom' },
  { id: 'P8', name: 'Tomas' },
  { id: 'P9', name: '' },
  { id: 'P10', name: 'Li' },
  { id: 'P11', name: 'Jan van Dijk' },
]

// The server only rejects capitals, so a lowercase name is the case that must never get through.
function leaks(text: string, names: string[]): string[] {
  const lower = text.toLowerCase()
  return names.filter((n) => lower.includes(n.toLowerCase()))
}

describe('prepareInstruction', () => {
  it('replaces names with ids and lowercases the rest', () => {
    const out = prepareInstruction("Grandma's album: 40 photos, mostly her with the grandkids, skip the dance floor", people)
    expect(out.text).toBe("P3's album: 40 photos, mostly her with the grandkids, skip the dance floor")
    expect(out.personIds).toEqual(['P3'])
    expect(out.ambiguous).toEqual([])
  })

  it('matches names typed in any case', () => {
    for (const typed of ['grandma', 'GRANDMA', 'gRaNdMa']) {
      expect(prepareInstruction(`album for ${typed}`, people).text).toBe('album for P3')
    }
  })

  it('matches names typed without accents, and accented text typed for plain names', () => {
    expect(prepareInstruction('photos of zygimantas dancing', people).text).toBe('photos of P5 dancing')
    expect(prepareInstruction('photos of Žygimantas', people).text).toBe('photos of P5')
    expect(prepareInstruction('photos of ŽYGIMANTAS', people).text).toBe('photos of P5')
    expect(prepareInstruction('with Tòm', people).text).toBe('with P7')
  })

  it('matches decomposed accents', () => {
    expect(prepareInstruction('with Žygimantas', people).text).toBe('with P5')
  })

  it('matches full names across hyphens, spaces and apostrophe styles', () => {
    for (const typed of ["Anne-Marie O'Brien", 'anne marie o’brien', 'ANNE–MARIE O`BRIEN']) {
      const out = prepareInstruction(`spreads of ${typed} at dinner`, people)
      expect(out.text).toBe('spreads of P6 at dinner')
      expect(leaks(out.text, ['anne', 'marie', 'brien'])).toEqual([])
    }
  })

  it('maps a part of a longer name to its person', () => {
    expect(prepareInstruction('Anna and Petrova', people).text).toBe('P4 and P4')
    expect(prepareInstruction('more of marie', people).text).toBe('more of P6')
    expect(prepareInstruction('jan and dijk', people).text).toBe('P11 and P11')
  })

  it('does not map surname particles on their own', () => {
    expect(prepareInstruction('a van full of cake', people).text).toBe('a van full of cake')
  })

  it('prefers the longest match', () => {
    expect(prepareInstruction('Tomas and Tom', people).text).toBe('P8 and P7')
    expect(prepareInstruction('Anna Petrova', people).personIds).toEqual(['P4'])
  })

  it('keeps word boundaries in every script', () => {
    expect(prepareInstruction('tomato soup at the venue', people).text).toBe('tomato soup at the venue')
    expect(prepareInstruction('atom bomb', people).text).toBe('atom bomb')
    expect(prepareInstruction('lights and lilies', people).text).toBe('lights and lilies')
    expect(prepareInstruction('Li, Tom; Grandma!', people).text).toBe('P10, P7; P3!')
  })

  it('maps possessives and every occurrence', () => {
    const out = prepareInstruction("Tom's cake, then Tom dancing, then TOM'S speech", people)
    expect(out.text).toBe("P7's cake, then P7 dancing, then P7's speech")
  })

  it('blocks a name shared by two people', () => {
    const twins = [
      { id: 'P1', name: 'Anna Petrova' },
      { id: 'P2', name: 'Anna Kowalska' },
    ]
    const out = prepareInstruction('mostly Anna', twins)
    expect(out.ambiguous).toEqual([{ word: 'Anna', ids: ['P1', 'P2'] }])
    expect(prepareInstruction('mostly anna petrova', twins)).toMatchObject({ text: 'mostly P1', ambiguous: [] })
  })

  it('keeps typed ids and fixes lowercase ones', () => {
    const out = prepareInstruction('P3 and p7 with p999', people)
    expect(out.text).toBe('P3 and P7 with p999')
    expect(out.personIds).toEqual(['P3', 'P7'])
  })

  it('leaves photo ids alone', () => {
    expect(prepareInstruction('start with photo_12 and Tom', people).text).toBe('start with photo_12 and P7')
  })

  it('ignores people without a name', () => {
    expect(prepareInstruction('an album', people).text).toBe('an album')
  })

  it('flags capitalised words that match no one', () => {
    const out = prepareInstruction('Album of Grandma with Dovydas and Tom. Then Kristina too', people)
    expect(out.unknownNames).toEqual(['Dovydas', 'Kristina'])
    expect(out.text).toBe('album of P3 with dovydas and P7. then kristina too')
    expect(prepareInstruction('Make it 30 photos and I want P3 first', people).unknownNames).toEqual([])
    expect(prepareInstruction("with O'Neill's kids", people).unknownNames).toEqual(["O'Neill"])
  })

  it('never sends a capital outside an id, whatever the input', () => {
    const inputs = ['ÉLODIE ET Grandma', 'İstanbul trip with ANNA', 'Ångström Æsir Œuvre', 'DJ set with LI']
    for (const input of inputs) {
      const { text } = prepareInstruction(input, people)
      expect(text.replace(/\bP\d+\b/g, '')).toBe(text.replace(/\bP\d+\b/g, '').toLowerCase())
    }
  })

  it('does not leak any known name in any of these requests', () => {
    const requests = [
      "Grandma's album: 40 photos, mostly her with the grandkids",
      'zygimantas & anna petrova at the beach',
      'ANNE-MARIE and tomas, then tom',
      'li at night, jan by the cake',
    ]
    const names = ['grandma', 'zygimantas', 'žygimantas', 'anna', 'petrova', 'anne', 'marie', 'tomas', 'jan', 'dijk']
    for (const r of requests) expect(leaks(prepareInstruction(r, people).text, names)).toEqual([])
  })

  describe('cases from the privacy review', () => {
    const more = [
      { id: 'P1', name: 'Anna Petrova' },
      { id: 'P2', name: 'Al Gore' },
      { id: 'P3', name: 'Gregor Strauß' },
      { id: 'P4', name: "Liam O'Brien" },
      { id: 'P5', name: 'Mary Ann' },
      { id: 'P12', name: 'Kim' },
    ]

    it('flags an unknown name that opens a sentence, but not common openers', () => {
      expect(prepareInstruction('Kate at the beach with Anna', more).unknownNames).toEqual(['Kate'])
      expect(prepareInstruction('Ok. Kate and Tom', more).unknownNames).toEqual(['Kate', 'Tom'])
      expect(prepareInstruction('Make an album. Please skip dancing', more).unknownNames).toEqual([])
    })

    it('maps a first name that is also a surname particle', () => {
      expect(prepareInstruction('more of al please', more).text).toBe('more of P2 please')
      expect(prepareInstruction('Album for Al and anna', more)).toMatchObject({ text: 'album for P2 and P1', unknownNames: [] })
    })

    it('matches spelling variants of known names', () => {
      expect(prepareInstruction('mostly strauss and Anna', more).text).toBe('mostly P3 and P1')
      expect(prepareInstruction('mostly STRAUSS', more).text).toBe('mostly P3')
      for (const typed of ['obrien', 'o brien', "o'brien", 'O’BRIEN']) expect(prepareInstruction(`with ${typed}`, more).text).toBe('with P4')
      for (const typed of ['maryann', 'mary ann', 'Mary-Ann']) expect(prepareInstruction(`with ${typed}`, more).text).toBe('with P5')
    })

    it('matches names next to digits and underscores without making a new id', () => {
      expect(prepareInstruction('anna2 and anna_p', more).text).toBe('P1 2 and P1 _p')
      expect(prepareInstruction('kim2', more).text).toBe('P12 2')
    })

    it('removes invisible characters before matching and sending', () => {
      const out = prepareInstruction('An\u200bna at dinner\u200d', more)
      expect(out.text).toBe('P1 at dinner')
    })

    it('matches full-width and other compatibility forms', () => {
      expect(prepareInstruction('ＡＮＮＡ at dinner', more).text).toBe('P1 at dinner')
    })
  })
})

describe('prepareInstruction with named parts of the day', () => {
  const parts = [
    { label: "Anna's hen do", number: 1 },
    { label: 'Ceremony', number: 2 },
    { label: 'Ceremony rehearsal', number: null },
  ]

  it('sends part numbers instead of the names the user gave the parts', () => {
    const out = prepareInstruction("skip anna's hen do, lots of ceremony, nothing from the ceremony rehearsal", people, parts)
    expect(out.text).toBe('skip part 1, lots of part 2, nothing from the skipped part')
    expect(leaks(out.text, ["hen do", 'rehearsal', 'anna'])).toEqual([])
  })

  it('leaves words that only contain a label alone', () => {
    expect(prepareInstruction('ceremonyless photos', people, parts).text).toBe('ceremonyless photos')
  })
})

describe('composeInstruction', () => {
  it('puts picked people first as ids, once each', () => {
    expect(composeInstruction(['P3', 'P7', 'P3'], '40 photos, skip dancing')).toBe('people: P3, P7. 40 photos, skip dancing')
    expect(composeInstruction(['P3'], '')).toBe('people: P3.')
    expect(composeInstruction([], 'an album of the cake')).toBe('an album of the cake')
  })

  it('drops anything that is not a person id', () => {
    expect(composeInstruction(['Grandma', 'P3', 'photo_1'], '')).toBe('people: P3.')
  })
})

