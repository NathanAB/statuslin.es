import type { GreyRows, RegionGrey } from './imagemagick'
import {
  bandAbovePrompt,
  cardBottom,
  drawnRows,
  promptTop,
  type RowProfile,
  uncutTop,
} from './rows'
import {
  CARD_MAX_HEIGHT,
  CONTENT,
  CROP_MARGIN,
  PAGE_GREY,
  PANE,
  PANE_BODY,
  PANE_BORDER_GREY,
  PANE_CARD_MAX_HEIGHT,
  PANE_MARGIN,
  PROMPT_BORDER_COLUMNS,
  PROMPT_BORDER_GREY,
  PROMPT_BORDER_ROWS,
  PROMPT_BOX,
  type Rect,
  SCROLL_GUTTER,
} from './screen'

/** Two grey levels of a flat border apart, and well under a text column's spread. */
const BORDER_TOLERANCE = 0.01

const isGrey = (level: number, grey: number) => Math.abs(level - grey) < BORDER_TOLERANCE

const isBorder = ({ mean, deviation }: RegionGrey, grey: number) =>
  isGrey(mean, grey) && deviation < BORDER_TOLERANCE

/**
 * The one-line prompt box as a shot has it, found by the lowest run of flat border grey in its
 * border's column. The run's foot places it, as a wrapped draft moves only its top. Null when no
 * run is as long as the box's border, or the box is lower than Desktop draws it.
 */
function findPromptBox(column: GreyRows): Rect | null {
  const { top, bottom } = PROMPT_BORDER_ROWS
  const length = bottom - top + 1
  let run = 0
  for (let row = column.length - 1; row >= 0; row--) {
    const onBorder = column[row]?.every((level) => isGrey(level, PROMPT_BORDER_GREY))
    run = onBorder ? run + 1 : 0
    if (run === length) {
      const shift = top - (PROMPT_BORDER_COLUMNS.prompt.y + row)
      return shift < 0 ? null : { ...PROMPT_BOX, y: PROMPT_BOX.y - shift }
    }
  }
  return null
}

export const layoutMismatch = (shot: 'baseline' | 'final shot') =>
  new Error(
    `the ${shot} matches neither layout in src/render/mods/desktop/screen.ts; re-measure it for this Desktop`,
  )

export type Layout = { layout: 'pane' } | { layout: 'chat'; promptBox: Rect }

/**
 * Which layout the final shot shows, read from the borders that place it, and where a chat has its
 * prompt box: a mod's PromptHint moves it up. A shot that matches neither layout means Desktop no
 * longer looks the way the fixed positions assume.
 */
export function readLayout({
  prompt,
  promptBesidePane,
  pane,
}: Record<keyof typeof PROMPT_BORDER_COLUMNS, GreyRows> & { pane: RegionGrey }): Layout {
  if (isBorder(pane, PANE_BORDER_GREY) && findPromptBox(promptBesidePane)) return { layout: 'pane' }
  const promptBox = findPromptBox(prompt)
  if (promptBox) return { layout: 'chat', promptBox }
  throw layoutMismatch('final shot')
}

export const readScrolled = ({ mean }: RegionGrey) => mean - PAGE_GREY > BORDER_TOLERANCE

/** A final shot with no pane open, read where the mod may draw. */
export interface ChatShot {
  /**
   * The bounding box, in CSS pixels, of what differs from the no-mod baseline (outside the prompt
   * text and the scrollbar gutter).
   */
  changed: Rect
  /**
   * The prompt text differs from the baseline's, which typed the same input steps: the mod restyled
   * it, so the prompt box is part of its drawing.
   */
  restylesPrompt: boolean
  /** The final shot, row by row, across the chat column. */
  rows: RowProfile
  /** The final shot, row by row, across the plate strips at the chat column's two edges. */
  plate: RowProfile
  /** The one-line prompt box where the shot has it: above PROMPT_BOX when a hint moved it up. */
  promptBox: Rect
  scrolled: boolean
}

/** Where to crop the shot for the mod page, and for its card. */
export interface Frame {
  rect: Rect
  card: Rect
}

/**
 * Above a band's plate, or below the prompt box, the blank rows a card keeps so its rounded corners
 * show.
 */
const CARD_PAD = 6

const clamp = (
  left: number,
  top: number,
  right: number,
  bottom: number,
  rightLimit: number = CONTENT.right,
): Rect => {
  const x = Math.max(CONTENT.left, left)
  const y = Math.max(CONTENT.top, top)
  return {
    x,
    y,
    width: Math.min(rightLimit, right) - x,
    height: Math.min(CONTENT.bottom, bottom) - y,
  }
}

const PANE_ONLY = clamp(
  PANE.x - PANE_MARGIN,
  PANE.y - PANE_MARGIN,
  PANE.x + PANE.width + PANE_MARGIN,
  PANE.y + PANE.height + PANE_MARGIN,
)

const PROMPT_RIGHT = PROMPT_BOX.x + PROMPT_BOX.width

/** How far down a card by the prompt box reaches: what the mod draws there, lowest first. */
type PromptReach = 'toolbar' | 'box' | 'band'

/**
 * The card when the mod draws by the prompt box: its band, from the plate down to the prompt box,
 * then the prompt box too when it restyles the prompt text, and the toolbar when it writes there.
 * Null when it draws none of them.
 */
function promptCard(
  { plate, promptBox }: ChatShot,
  left: number,
  right: number,
  reach: PromptReach,
): Rect | null {
  const boxTop = promptTop(plate, promptBox)
  const band = bandAbovePrompt(plate, boxTop)
  if (!band && reach === 'band') return null
  const top = band ? band.top - CARD_PAD : boxTop - CROP_MARGIN
  const bottom = {
    toolbar: CONTENT.bottom,
    box: promptBox.y + promptBox.height + CARD_PAD,
    band: boxTop,
  }[reach]
  return clamp(left, top, right, bottom)
}

/**
 * The card when a pane is open: the pane's body inside its border, from the first row the mod
 * draws to the last, down to PANE_CARD_MAX_HEIGHT. Null when nothing shows in the body.
 */
function paneCard(pane: RowProfile): Rect | null {
  const bodyBottom = PANE_BODY.y + PANE_BODY.height
  const drawn = drawnRows(pane, PANE_BODY.y, bodyBottom)
  if (!drawn) return null
  const top = Math.max(PANE_BODY.y, drawn.top - CROP_MARGIN)
  const end = Math.min(bodyBottom, drawn.bottom + 1 + CROP_MARGIN)
  const bottom = cardBottom(pane, top, end, PANE_CARD_MAX_HEIGHT)
  return { x: PANE_BODY.x, y: top, width: PANE_BODY.width, height: bottom - top }
}

/** The top of the crop, down to about CARD_MAX_HEIGHT. */
const topCard = (rect: Rect, bottom: number): Rect => ({ ...rect, height: bottom - rect.y })

/**
 * Where to crop a shot with no pane open: the chat column from the topmost change, or the prompt
 * box if lower, down through the toolbar, widened to a change outside it (a toast) but never into
 * the scrollbar gutter, and never starting halfway through an element.
 */
export function frameChat(chat: ChatShot): Frame {
  const { changed, rows, promptBox, restylesPrompt, scrolled } = chat
  // A change inside the margin, such as an antialiased edge, is already in the crop.
  const left = Math.min(PROMPT_BOX.x, changed.x + CROP_MARGIN) - CROP_MARGIN
  const right = Math.max(PROMPT_RIGHT, changed.x + changed.width - CROP_MARGIN) + CROP_MARGIN
  const top = uncutTop(
    rows,
    Math.max(CONTENT.top, Math.min(promptBox.y, changed.y) - CROP_MARGIN),
    scrolled,
  )
  const rect = clamp(left, top, right, CONTENT.bottom, SCROLL_GUTTER.x)
  const toolbar = changed.y + changed.height > promptBox.y + promptBox.height
  const reach: PromptReach = toolbar ? 'toolbar' : restylesPrompt ? 'box' : 'band'
  const card =
    promptCard(chat, PROMPT_BOX.x - CROP_MARGIN, PROMPT_RIGHT + CROP_MARGIN, reach) ??
    topCard(rect, cardBottom(rows, rect.y, rect.y + rect.height))
  return { rect, card }
}

/**
 * Where to crop a shot with a pane open, from `pane`, the shot read row by row across the pane's
 * body. The chat column narrows, so a comparison with the baseline says nothing and the crop is
 * fixed: the pane alone. Its card is what the mod draws in the pane, never a band beside it that
 * the crop leaves out.
 */
export function framePane(pane: RowProfile): Frame {
  const rect = PANE_ONLY
  const card = paneCard(pane) ?? topCard(rect, rect.y + Math.min(CARD_MAX_HEIGHT, rect.height))
  return { rect, card }
}
