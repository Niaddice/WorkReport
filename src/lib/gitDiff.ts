import type { DiffHunk, DiffLineItem, FileDiffPayload } from './gitApi'

export interface GitDiffLine {
  text: string
  kind: 'meta' | 'hunk' | 'add' | 'remove' | 'context'
  oldLine: number | null
  newLine: number | null
  patch?: string
}

export interface SideBySideDiffRow {
  kind: 'hunk' | 'pair'
  header?: string
  patch?: string
  leftLine?: number | null
  leftText?: string
  leftKind?: 'context' | 'remove' | 'empty'
  rightLine?: number | null
  rightText?: string
  rightKind?: 'context' | 'add' | 'empty'
}

/** Parse unified hunks; metadata and missing-newline markers never advance line numbers. */
export function parseGitDiff(text: string) {
  let oldLine: number | null = null
  let newLine: number | null = null
  let oldRemaining = 0
  let newRemaining = 0
  let additions = 0
  let deletions = 0
  const source = text.split('\n')
  if (source.at(-1) === '') source.pop()
  const lines: GitDiffLine[] = source.map((text) => {
    const row: GitDiffLine = { text, kind: 'meta', oldLine: null, newLine: null }
    const inHunk = oldRemaining > 0 || newRemaining > 0
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[3])
      oldRemaining = hunk[2] === undefined ? 1 : Number(hunk[2])
      newRemaining = hunk[4] === undefined ? 1 : Number(hunk[4])
      row.kind = 'hunk'
    } else if (text.startsWith('diff ') || (!inHunk && (text.startsWith('--- ') || text.startsWith('+++ ')))) {
      oldLine = newLine = null
      oldRemaining = newRemaining = 0
    } else if (text.startsWith('+')) {
      row.kind = 'add'
      row.newLine = newRemaining > 0 ? newLine : null
      if (newLine !== null && newRemaining > 0) {
        newLine++
        newRemaining--
      }
      additions++
    } else if (text.startsWith('-')) {
      row.kind = 'remove'
      row.oldLine = oldRemaining > 0 ? oldLine : null
      if (oldLine !== null && oldRemaining > 0) {
        oldLine++
        oldRemaining--
      }
      deletions++
    } else if (text.startsWith(' ') && inHunk && oldLine !== null && newLine !== null) {
      row.kind = 'context'
      row.oldLine = oldLine++
      row.newLine = newLine++
      oldRemaining--
      newRemaining--
    }
    return row
  })

  // Group diff header and each hunk to build valid unified patches for hunk staging
  let currentHeader: string[] = []
  let currentHunk: GitDiffLine | null = null
  let currentHunkLines: string[] = []

  function finalizeHunk() {
    if (currentHunk && currentHeader.length > 0) {
      currentHunk.patch = `${currentHeader.join('\n')}\n${currentHunkLines.join('\n')}\n`
    }
    currentHunk = null
    currentHunkLines = []
  }

  for (const line of lines) {
    if (line.text.startsWith('diff --git ')) {
      finalizeHunk()
      currentHeader = [line.text]
    } else if (line.kind === 'hunk') {
      finalizeHunk()
      currentHunk = line
      currentHunkLines = [line.text]
    } else if (currentHunk) {
      currentHunkLines.push(line.text)
    } else {
      currentHeader.push(line.text)
    }
  }
  finalizeHunk()

  return { lines, additions, deletions }
}

function alignHunkLines(lines: readonly DiffLineItem[]): SideBySideDiffRow[] {
  const rows: SideBySideDiffRow[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.kind === 'context') {
      rows.push({
        kind: 'pair',
        leftLine: line.oldLine,
        leftText: line.content,
        leftKind: 'context',
        rightLine: line.newLine,
        rightText: line.content,
        rightKind: 'context',
      })
      i++
      continue
    }

    const removes: DiffLineItem[] = []
    const adds: DiffLineItem[] = []
    while (i < lines.length && lines[i]!.kind === 'remove') {
      removes.push(lines[i]!)
      i++
    }
    while (i < lines.length && lines[i]!.kind === 'add') {
      adds.push(lines[i]!)
      i++
    }

    const count = Math.max(removes.length, adds.length)
    for (let k = 0; k < count; k++) {
      const rem = removes[k]
      const add = adds[k]
      rows.push({
        kind: 'pair',
        leftLine: rem ? rem.oldLine : null,
        leftText: rem ? rem.content : '',
        leftKind: rem ? 'remove' : 'empty',
        rightLine: add ? add.newLine : null,
        rightText: add ? add.content : '',
        rightKind: add ? 'add' : 'empty',
      })
    }
  }
  return rows
}

/** Build aligned Side-by-Side rows from structured hunks or fallback raw unified diff. */
export function buildSideBySideRows(
  payload: Pick<FileDiffPayload, 'hunks' | 'rawDiff' | 'originalContent' | 'modifiedContent'>,
): SideBySideDiffRow[] {
  if (payload.hunks.length > 0) {
    const rows: SideBySideDiffRow[] = []
    for (const hunk of payload.hunks) {
      rows.push({
        kind: 'hunk',
        header: hunk.header,
        patch: hunk.patch,
      })
      rows.push(...alignHunkLines(hunk.lines))
    }
    return rows
  }

  // Fallback for untracked / parsed raw diffs without structured backend hunks
  const parsed = parseGitDiff(payload.rawDiff)
  const fallbackHunks: DiffHunk[] = []
  let active: DiffHunk | null = null
  for (const line of parsed.lines) {
    if (line.kind === 'hunk') {
      if (active) fallbackHunks.push(active)
      active = {
        header: line.text,
        oldStart: 0,
        oldLines: 0,
        newStart: 0,
        newLines: 0,
        patch: line.patch ?? '',
        lines: [],
      }
    } else if (active && (line.kind === 'add' || line.kind === 'remove' || line.kind === 'context')) {
      active.lines.push({
        kind: line.kind,
        oldLine: line.oldLine,
        newLine: line.newLine,
        content: line.text.slice(1),
      })
    }
  }
  if (active) fallbackHunks.push(active)

  if (fallbackHunks.length > 0) {
    const rows: SideBySideDiffRow[] = []
    for (const hunk of fallbackHunks) {
      rows.push({ kind: 'hunk', header: hunk.header, patch: hunk.patch })
      rows.push(...alignHunkLines(hunk.lines))
    }
    return rows
  }

  // Pure new/untracked file preview without @@ headers
  if (payload.modifiedContent || payload.originalContent) {
    const origLines = payload.originalContent ? payload.originalContent.split('\n') : []
    const modLines = payload.modifiedContent ? payload.modifiedContent.split('\n') : []
    if (origLines.at(-1) === '') origLines.pop()
    if (modLines.at(-1) === '') modLines.pop()
    const count = Math.max(origLines.length, modLines.length)
    const rows: SideBySideDiffRow[] = []
    for (let i = 0; i < count; i++) {
      const hasLeft = i < origLines.length
      const hasRight = i < modLines.length
      rows.push({
        kind: 'pair',
        leftLine: hasLeft ? i + 1 : null,
        leftText: origLines[i] ?? '',
        leftKind: hasLeft ? (hasRight ? 'context' : 'remove') : 'empty',
        rightLine: hasRight ? i + 1 : null,
        rightText: modLines[i] ?? '',
        rightKind: hasRight ? (hasLeft ? 'context' : 'add') : 'empty',
      })
    }
    return rows
  }

  return []
}
