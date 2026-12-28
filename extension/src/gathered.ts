import type { Pointed, Shot } from '@playbug/core'
import { edit } from './store'

/**
 * What somebody collects around a bug before there is a report: marks, elements they
 * pointed at, screenshots. Kept by the extension rather than by the page, because the page
 * can be left, and none of it needs a recording to be worth having.
 */

/** A moment, or an element at a moment. */
export interface Note {
  id: string
  /** Wall clock. It becomes a time in the recording when the report is put together. */
  at: number
  /** The page it was made on. With no recording running, a note is about that page only. */
  origin: string
  label: string
  /** What was pressed last, for a mark nobody wrote anything on. */
  near: string
  pointed?: Omit<Pointed, 't' | 'shouldBe'>
}

export const NOTES = 'notes'
/** The page can ask for a mark, and it must not be able to fill the panel with them. */
const NOTE_LIMIT = 50
/** A mark from this morning is not about the report somebody writes tonight. */
const NOTE_MAX_AGE = 3_600_000

export const addNote = (note: Note): Promise<Note[]> =>
  edit<Note[]>(NOTES, [], notes => [...notes, note].slice(-NOTE_LIMIT))
export const labelNote = (id: string, label: string): Promise<Note[]> =>
  edit<Note[]>(NOTES, [], notes => notes.map(note => (note.id === id ? { ...note, label } : note)))
export const dropNote = (id: string): Promise<Note[]> =>
  edit<Note[]>(NOTES, [], notes => notes.filter(note => note.id !== id))
export const clearNotes = (): Promise<Note[]> => edit<Note[]>(NOTES, [], () => [])

/** The ones that belong to what is on screen now. A recording follows people between sites, so it takes them all. */
export const notesFor = (notes: Note[], origin: string, recordingSince: number | null): Note[] =>
  notes.filter(note =>
    recordingSince === null
      ? note.origin === origin && Date.now() - note.at < NOTE_MAX_AGE
      : note.at >= recordingSince - 1000,
  )

// ── screenshots ──────────────────────────────────────────────────────────────

export const SHOTS = 'shots'
/** Eight full-viewport shots already approach the capsule size cap. */
export const MAX_SHOTS = 8

/** Adds a screenshot, or puts a marked-up copy back where the original was. `t` is wall clock until it is sent. */
export const keepShot = (shot: Shot): Promise<Shot[]> =>
  edit<Shot[]>(SHOTS, [], shots =>
    shots.some(kept => kept.id === shot.id)
      ? shots.map(kept => (kept.id === shot.id ? { ...shot, t: kept.t } : kept))
      : [...shots, { ...shot, t: Date.now() }].slice(-MAX_SHOTS),
  )
export const dropShot = (id: string): Promise<Shot[]> =>
  edit<Shot[]>(SHOTS, [], shots => shots.filter(shot => shot.id !== id))
export const setShots = (shots: Shot[]): Promise<Shot[]> => edit<Shot[]>(SHOTS, [], () => shots)
