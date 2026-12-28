import type { AnalysisSandbox } from './desktop-sandbox'
import { type ChatShot, type Frame, frameChat, framePane, layoutMismatch } from './framing'
import {
  changedBoxCommand,
  changedInRegionCommand,
  croppedPngCommand,
  parseChangedBox,
  parseRowSignatures,
  rowSignatureCommand,
} from './imagemagick'
import { expectOk } from './interact'
import { checkedPixelPng } from './png'
import {
  bandAbovePrompt,
  drawnRows,
  keptRowCuts,
  promptTop,
  type RowCut,
  type RowProfile,
  type RowSignature,
  rowsNotInBaseline,
  userBubbleRows,
  wholeElements,
} from './rows'
import {
  CHAT_COLUMN,
  CONTENT,
  CROP_MARGIN,
  MESSAGE_COLUMN,
  PANE_BODY,
  PROMPT_BOX,
  PROMPT_TEXT,
  plateStrips,
  type Rect,
  SCALE,
  SCROLL_GUTTER,
  WINDOW,
} from './screen'
import { BASELINE, layoutOf, rowProfile, SHOT } from './shot-reads'
import type { DesktopImage, DesktopShot } from './types'

export interface ShotsToAnalyse {
  /** The mod session's full final shot, as printed by its sandbox. Untrusted. */
  shot: Uint8Array
  /** The no-mod session's full final shot, after the same input steps. */
  baseline: Uint8Array
  /**
   * The sessions typed input steps. Their turns show in both chats, but a slash command's differ
   * without the plugin, and no turn of theirs is the mod's drawing.
   */
  typedSteps: boolean
  /**
   * A step was a slash command, which Desktop colours in the user's message only when the plugin
   * that owns it is loaded: that message differs from the baseline's, though the mod drew nothing
   * in it. With no slash command a changed message is the mod's, such as one it redacts.
   */
  typedSlashCommand: boolean
}

export type Analysis =
  { kind: 'nothing' } | ({ kind: 'shot' } & Pick<DesktopShot, 'png' | 'width' | 'height' | 'card'>)

/** How many rows a hint moved the prompt box up. */
const promptShift = (promptBox: Rect): number => PROMPT_BOX.y - promptBox.y

/** What the input steps type into, where the shot has its prompt box. */
const promptText = (promptBox: Rect): Rect => ({
  ...PROMPT_TEXT,
  y: PROMPT_TEXT.y - promptShift(promptBox),
})

async function changedBox(analysis: AnalysisSandbox, masks: Rect[]): Promise<Rect | null> {
  const compare = changedBoxCommand(BASELINE, SHOT, [...masks, SCROLL_GUTTER])
  return parseChangedBox(
    expectOk(await analysis.run(compare), 'comparing with the baseline').stdout,
  )
}

/**
 * Whether the prompt text differs from the baseline's. The baseline typed the same input steps, so
 * a difference there is the mod restyling what was typed, as a mod that underlines words does.
 */
async function restyledPrompt(analysis: AnalysisSandbox, promptBox: Rect): Promise<boolean> {
  const compare = changedInRegionCommand(BASELINE, SHOT, PROMPT_TEXT, promptText(promptBox))
  const { stdout } = expectOk(await analysis.run(compare), 'comparing the prompt text')
  return parseChangedBox(stdout) !== null
}

/** Where the chat ends: at the band's top, or at the prompt box when there is no band. */
function chatBottom(plate: RowProfile, promptBox: Rect): number {
  const top = promptTop(plate, promptBox)
  return bandAbovePrompt(plate, top)?.top ?? top
}

/**
 * The chat column above the chat's bottom: where the input steps' own turns show (each step's
 * message, and the reply or spinner it leaves). Widened by the crop margin, as a reply's
 * antialiased first glyph reaches past the column's edge.
 */
function stepTurns(plate: RowProfile, promptBox: Rect): Rect {
  const bottom = chatBottom(plate, promptBox)
  return {
    x: CHAT_COLUMN.x - CROP_MARGIN,
    y: CONTENT.top,
    width: CHAT_COLUMN.width + 2 * CROP_MARGIN,
    height: bottom - CONTENT.top,
  }
}

/**
 * The crop with `cuts` left out, re-encoded from its pixels alone and checked to hold nothing
 * else.
 */
async function cropped(
  analysis: AnalysisSandbox,
  rect: Rect,
  cuts: readonly RowCut[] = [],
): Promise<DesktopImage> {
  const height = rect.height - cuts.reduce((rows, cut) => rows + cut.rows, 0)
  const png = checkedPixelPng(await analysis.readPng(croppedPngCommand(SHOT, rect, cuts)), {
    width: rect.width * SCALE,
    height: height * SCALE,
  })
  return { png, width: rect.width, height }
}

/** The page crop with `cuts` left out, and the card crop. */
async function croppedShot(
  analysis: AnalysisSandbox,
  { rect, card }: Frame,
  cuts: readonly RowCut[] = [],
): Promise<Analysis> {
  const page = await cropped(analysis, rect, cuts)
  return { kind: 'shot', ...page, card: await cropped(analysis, card) }
}

async function userBubbles(analysis: AnalysisSandbox, path: string): Promise<boolean[]> {
  const [left, right] = plateStrips(MESSAGE_COLUMN)
  if (!left || !right) throw new Error('the message column has two edge strips')
  return userBubbleRows(
    await rowProfile(analysis, [left], path),
    await rowProfile(analysis, [right], path),
  )
}

/** Each row's signature across `rect`'s columns. */
async function rowSignatures(
  analysis: AnalysisSandbox,
  path: string,
  rect: Rect,
): Promise<RowSignature[]> {
  const { stdout } = expectOk(
    await analysis.run(rowSignatureCommand(path, { x: rect.x, width: rect.width })),
    'reading the row signatures',
  )
  return parseRowSignatures(stdout, WINDOW.height)
}

/**
 * The cuts that leave only what the mod drew in a chat crop, as the terminal crop keeps only rows
 * off the common subsequence: every row the baseline has too, though the mod's drawing pushed it
 * down, and, after a slash command, the user's own messages whole, as the baseline may complete a
 * command to another. A message is one only where the baseline has one at that height too, or as far
 * below as a hint moved the prompt box up, so nothing the mod draws on the right is taken for one.
 * When a hint moved the prompt box, everything from the chat's bottom down is kept: it is no longer
 * at the height the baseline has it. Null when nothing is left.
 */
async function chatCuts(
  analysis: AnalysisSandbox,
  rect: Rect,
  { rows, plate, promptBox, restylesPrompt }: ChatShot,
  typedSlashCommand: boolean,
): Promise<RowCut[] | null> {
  const shift = promptShift(promptBox)
  const bottom = chatBottom(plate, promptBox)
  const inChat = (y: number) => y < bottom
  const notInBaseline = rowsNotInBaseline(
    await rowSignatures(analysis, SHOT, rect),
    await rowSignatures(analysis, BASELINE, rect),
    bottom,
  )
  const noMessages = notInBaseline.map(() => false)
  const shotMessages = typedSlashCommand ? await userBubbles(analysis, SHOT) : noMessages
  const baselineMessages = typedSlashCommand ? await userBubbles(analysis, BASELINE) : noMessages
  const messages = wholeElements(
    shotMessages.map(
      (message, y) =>
        message && inChat(y) && Boolean(baselineMessages[y] || baselineMessages[y + shift]),
    ),
    rows,
  )
  // Restyled text keeps its shape, so its rows match the baseline's and would be cut.
  const boxTop = promptTop(plate, promptBox)
  const inBox = (y: number) => restylesPrompt && y >= boxTop && y < promptBox.y + promptBox.height
  const moved = shift > 0 ? drawnRows(rows, bottom, WINDOW.height) : null
  const inMoved = (y: number) => moved !== null && y >= moved.top && y <= moved.bottom
  const kept = notInBaseline.map((row, y) => (row && !messages[y]) || inBox(y) || inMoved(y))
  return keptRowCuts(kept, rect.y, rect.y + rect.height)
}

/**
 * Frames a mod's final shot against the baseline in a fresh sandbox no mod code has run in, and
 * returns the page crop and the card crop, each re-encoded from its pixels alone.
 */
export async function analyseShot(
  analysis: AnalysisSandbox,
  { shot, baseline, typedSteps, typedSlashCommand }: ShotsToAnalyse,
): Promise<Analysis> {
  await analysis.writeFiles([
    { path: SHOT, data: shot },
    { path: BASELINE, data: baseline },
  ])
  const baselineLayout = await layoutOf(analysis, BASELINE)
  if (baselineLayout.layout !== 'chat') throw new Error('the baseline shows a pane')
  // Only a mod's hint moves the prompt box, so in the baseline it means Desktop itself changed.
  if (promptShift(baselineLayout.promptBox) !== 0) throw layoutMismatch('baseline')
  const shotLayout = await layoutOf(analysis, SHOT)
  if (shotLayout.layout === 'pane') {
    // A pane's crop is fixed, and the pane's rows never match the baseline, which has no pane.
    return croppedShot(analysis, framePane(await rowProfile(analysis, [PANE_BODY])))
  }
  const { promptBox, scrolled } = shotLayout
  const typed = promptText(promptBox)
  const restylesPrompt = await restyledPrompt(analysis, promptBox)
  // changedBox leaves the prompt text out, so restyled text is the drawing when nothing else changed.
  const drawn = async (masks: Rect[] = []) =>
    (await changedBox(analysis, [typed, ...masks])) ?? (restylesPrompt ? typed : null)
  const changed = await drawn()
  if (!changed) return { kind: 'nothing' }
  const plate = await rowProfile(analysis, plateStrips(CHAT_COLUMN))
  // The steps' turns are not the mod's drawing, so they cannot make a shot; a crop still shows them.
  if (typedSteps && !(await drawn([stepTurns(plate, promptBox)]))) return { kind: 'nothing' }
  const rows = await rowProfile(analysis, [CHAT_COLUMN])
  const chat: ChatShot = { changed, rows, plate, promptBox, restylesPrompt, scrolled }
  const frame = frameChat(chat)
  const cuts = await chatCuts(analysis, frame.rect, chat, typedSlashCommand)
  if (!cuts) return { kind: 'nothing' }
  return croppedShot(analysis, frame, cuts)
}
