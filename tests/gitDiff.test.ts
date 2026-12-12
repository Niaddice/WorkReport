import { describe, expect, it } from 'vitest'
import { buildSideBySideRows, parseGitDiff } from '../src/lib/gitDiff'

describe('unified Git diff display', () => {
  it('numbers old and new hunks independently and excludes file metadata from statistics', () => {
    const result = parseGitDiff(
      'diff --git a/old b/new\n--- a/old\n+++ b/new\n@@ -7,3 +9,3 @@\n same\n-old\n+new\n tail\n\\ No newline at end of file\n@@ -20,0 +23,1 @@\n+added\n',
    )
    expect(result.additions).toBe(2)
    expect(result.deletions).toBe(1)
    expect(result.lines.slice(4, 8).map((row) => [row.oldLine, row.newLine])).toEqual([
      [7, 9],
      [8, null],
      [null, 10],
      [9, 11],
    ])
    expect(result.lines.at(-1)).toMatchObject({ oldLine: null, newLine: 23, kind: 'add' })
    expect(result.lines[8]).toMatchObject({ oldLine: null, newLine: null, kind: 'meta' })
  })
  it('keeps header-like source code inside hunks and resets numbering for the next file', () => {
    const result = parseGitDiff(
      '@@ -1 +1 @@\n--- decrement\n+++ increment\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -100 +200 @@\n-old\n+new',
    )
    expect(result.lines[1]).toMatchObject({ kind: 'remove', oldLine: 1 })
    expect(result.lines[2]).toMatchObject({ kind: 'add', newLine: 1 })
    expect(result.lines.at(-1)).toMatchObject({ kind: 'add', newLine: 200 })
    expect(result.additions).toBe(2)
    expect(result.deletions).toBe(2)
  })
  it('extracts valid hunk patches with file headers attached for staging', () => {
    const raw = [
      'diff --git a/test.txt b/test.txt',
      'index 123456..789abc 100644',
      '--- a/test.txt',
      '+++ b/test.txt',
      '@@ -1,3 +1,3 @@',
      ' line 1',
      '-line 2',
      '+line 2 modified',
      ' line 3',
      '@@ -10,3 +10,3 @@',
      ' line 10',
      '-line 11',
      '+line 11 modified',
      ' line 12',
    ].join('\n')

    const result = parseGitDiff(raw)
    const hunkLines = result.lines.filter((l) => l.kind === 'hunk')
    expect(hunkLines).toHaveLength(2)

    expect(hunkLines[0].patch).toBe(
      [
        'diff --git a/test.txt b/test.txt',
        'index 123456..789abc 100644',
        '--- a/test.txt',
        '+++ b/test.txt',
        '@@ -1,3 +1,3 @@',
        ' line 1',
        '-line 2',
        '+line 2 modified',
        ' line 3',
        '',
      ].join('\n'),
    )

    expect(hunkLines[1].patch).toBe(
      [
        'diff --git a/test.txt b/test.txt',
        'index 123456..789abc 100644',
        '--- a/test.txt',
        '+++ b/test.txt',
        '@@ -10,3 +10,3 @@',
        ' line 10',
        '-line 11',
        '+line 11 modified',
        ' line 12',
        '',
      ].join('\n'),
    )
  })

  it('does not invent line numbers for binary diffs or fragments without a hunk header', () => {
    expect(parseGitDiff('Binary files a/a and b/a differ').lines[0]).toMatchObject({
      kind: 'meta',
      oldLine: null,
      newLine: null,
    })
    expect(parseGitDiff('+fragment').lines[0]).toMatchObject({ kind: 'add', oldLine: null, newLine: null })
    expect(parseGitDiff('').lines).toEqual([])
  })

  it('aligns structured hunks into side-by-side pairs', () => {
    const rows = buildSideBySideRows({
      hunks: [
        {
          header: '@@ -1,3 +1,4 @@',
          oldStart: 1,
          oldLines: 3,
          newStart: 1,
          newLines: 4,
          patch:
            'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,4 @@\n line1\n-old\n+new1\n+new2\n line3\n',
          lines: [
            { kind: 'context', oldLine: 1, newLine: 1, content: 'line1' },
            { kind: 'remove', oldLine: 2, newLine: null, content: 'old' },
            { kind: 'add', oldLine: null, newLine: 2, content: 'new1' },
            { kind: 'add', oldLine: null, newLine: 3, content: 'new2' },
            { kind: 'context', oldLine: 3, newLine: 4, content: 'line3' },
          ],
        },
      ],
      rawDiff: '',
      originalContent: 'line1\nold\nline3\n',
      modifiedContent: 'line1\nnew1\nnew2\nline3\n',
    })
    expect(rows).toHaveLength(5)
    expect(rows[0]).toMatchObject({ kind: 'hunk', header: '@@ -1,3 +1,4 @@' })
    expect(rows[2]).toMatchObject({
      kind: 'pair',
      leftLine: 2,
      leftText: 'old',
      leftKind: 'remove',
      rightLine: 2,
      rightText: 'new1',
      rightKind: 'add',
    })
    expect(rows[3]).toMatchObject({
      kind: 'pair',
      leftLine: null,
      leftKind: 'empty',
      rightLine: 3,
      rightText: 'new2',
      rightKind: 'add',
    })
  })
})
