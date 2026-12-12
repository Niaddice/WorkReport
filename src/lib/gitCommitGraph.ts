export interface GraphInputCommit {
  hash: string
  parents: string[]
}

export interface GraphEdge {
  fromLane: number
  toLane: number
  colorIndex: number
}

export interface GraphNodeRow {
  hash: string
  lane: number
  colorIndex: number
  isMerge: boolean
  laneCount: number
  incomingEdges: GraphEdge[]
  outgoingEdges: GraphEdge[]
}

const LANE_PALETTE_COUNT = 6

/**
 * Compute per-row DAG lanes and edges for SVG commit graph rendering.
 * Keeps active branch tips in stable vertical columns like IntelliJ IDEA's Git Log.
 */
export function buildCommitGraph(commits: readonly GraphInputCommit[]): GraphNodeRow[] {
  const activeLanes: Array<{ hash: string; colorIndex: number } | null> = []
  let nextColor = 0

  const allocateColor = () => {
    const idx = nextColor % LANE_PALETTE_COUNT
    nextColor++
    return idx
  }

  return commits.map((commit) => {
    let lane = activeLanes.findIndex((item) => item?.hash === commit.hash)
    let colorIndex: number

    if (lane === -1) {
      lane = activeLanes.findIndex((item) => item === null)
      colorIndex = allocateColor()
      if (lane === -1) {
        lane = activeLanes.length
        activeLanes.push({ hash: commit.hash, colorIndex })
      } else {
        activeLanes[lane] = { hash: commit.hash, colorIndex }
      }
    } else {
      colorIndex = activeLanes[lane]!.colorIndex
    }

    const incomingEdges: GraphEdge[] = []
    for (let i = 0; i < activeLanes.length; i++) {
      const slot = activeLanes[i]
      if (!slot) continue
      if (slot.hash === commit.hash) {
        incomingEdges.push({ fromLane: i, toLane: lane, colorIndex: slot.colorIndex })
        if (i !== lane) {
          activeLanes[i] = null
        }
      } else {
        incomingEdges.push({ fromLane: i, toLane: i, colorIndex: slot.colorIndex })
      }
    }

    const outgoingEdges: GraphEdge[] = []
    const [firstParent, ...extraParents] = commit.parents

    // Assign first parent to current lane to keep branch trunk vertical
    if (firstParent) {
      const existingParentLane = activeLanes.findIndex((item, idx) => idx !== lane && item?.hash === firstParent)
      if (existingParentLane !== -1) {
        outgoingEdges.push({ fromLane: lane, toLane: existingParentLane, colorIndex })
        activeLanes[lane] = null
      } else {
        activeLanes[lane] = { hash: firstParent, colorIndex }
        outgoingEdges.push({ fromLane: lane, toLane: lane, colorIndex })
      }
    } else {
      activeLanes[lane] = null
    }

    // Extra parents (merges) branch out to existing lanes or free slots
    for (const parentHash of extraParents) {
      let targetLane = activeLanes.findIndex((item) => item?.hash === parentHash)
      if (targetLane === -1) {
        targetLane = activeLanes.findIndex((item) => item === null)
        const mergeColor = allocateColor()
        if (targetLane === -1) {
          targetLane = activeLanes.length
          activeLanes.push({ hash: parentHash, colorIndex: mergeColor })
        } else {
          activeLanes[targetLane] = { hash: parentHash, colorIndex: mergeColor }
        }
        outgoingEdges.push({ fromLane: lane, toLane: targetLane, colorIndex: mergeColor })
      } else {
        const targetColor = activeLanes[targetLane]?.colorIndex ?? colorIndex
        outgoingEdges.push({ fromLane: lane, toLane: targetLane, colorIndex: targetColor })
      }
    }

    // Propagate continuing lanes
    for (let i = 0; i < activeLanes.length; i++) {
      const slot = activeLanes[i]
      if (!slot) continue
      if (i === lane || outgoingEdges.some((e) => e.toLane === i && e.fromLane === lane)) continue
      outgoingEdges.push({ fromLane: i, toLane: i, colorIndex: slot.colorIndex })
    }

    // Trim trailing empty slots
    while (activeLanes.length > 0 && activeLanes[activeLanes.length - 1] === null) {
      activeLanes.pop()
    }

    const maxEdgeLane = Math.max(
      lane,
      ...incomingEdges.map((e) => Math.max(e.fromLane, e.toLane)),
      ...outgoingEdges.map((e) => Math.max(e.fromLane, e.toLane)),
      0,
    )

    return {
      hash: commit.hash,
      lane,
      colorIndex,
      isMerge: commit.parents.length > 1,
      laneCount: maxEdgeLane + 1,
      incomingEdges,
      outgoingEdges,
    }
  })
}

/** Fuzzy subsequence + substring match (e.g. "fm" matches "feat/main") for IDEA Speed Search. */
export function fuzzyMatch(text: string, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  const hay = text.toLowerCase()
  if (hay.includes(needle)) return true
  let qi = 0
  for (let i = 0; i < hay.length && qi < needle.length; i++) {
    if (hay[i] === needle[qi]) qi++
  }
  return qi === needle.length
}

/** Format commit timestamp into compact IDEA-style relative / short date labels. */
export function formatCommitRelativeTime(isoOrUnix: string | number, nowMs = Date.now()): string {
  const ms = typeof isoOrUnix === 'number' ? isoOrUnix * 1000 : Date.parse(isoOrUnix)
  if (Number.isNaN(ms) || ms <= 0) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay === 1) return '昨天'
  if (diffDay < 7) return `${diffDay} 天前`
  const d = new Date(ms)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  if (d.getFullYear() === new Date(nowMs).getFullYear()) {
    return `${mm}-${dd}`
  }
  return `${d.getFullYear()}-${mm}-${dd}`
}
