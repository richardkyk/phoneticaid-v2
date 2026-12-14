export interface LineDiffOp {
  type: 'same' | 'add' | 'remove'
  text: string
}

const MAX_LCS_CELLS = 250_000

function splitLines(text: string): Array<string> {
  if (text.length === 0) return []
  return text.replace(/\r\n?/g, '\n').split('\n')
}

export function computeLineDiff(
  beforeText: string,
  afterText: string,
): Array<LineDiffOp> {
  const before = splitLines(beforeText)
  const after = splitLines(afterText)

  let prefix = 0
  const maxPrefix = Math.min(before.length, after.length)
  while (prefix < maxPrefix && before[prefix] === after[prefix]) {
    prefix++
  }

  let suffix = 0
  const maxSuffix = Math.min(before.length - prefix, after.length - prefix)
  while (
    suffix < maxSuffix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++
  }

  const ops: Array<LineDiffOp> = []
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'same', text: before[i] })
  }

  const midBefore = before.slice(prefix, before.length - suffix)
  const midAfter = after.slice(prefix, after.length - suffix)
  const m = midBefore.length
  const n = midAfter.length

  if (m === 0) {
    for (const line of midAfter) ops.push({ type: 'add', text: line })
  } else if (n === 0) {
    for (const line of midBefore) ops.push({ type: 'remove', text: line })
  } else if (m * n > MAX_LCS_CELLS) {
    for (const line of midBefore) ops.push({ type: 'remove', text: line })
    for (const line of midAfter) ops.push({ type: 'add', text: line })
  } else {
    const cols = n + 1
    const dp = new Int32Array((m + 1) * cols)
    for (let i = m - 1; i >= 0; i--) {
      const rowOffset = i * cols
      const nextRowOffset = (i + 1) * cols
      for (let j = n - 1; j >= 0; j--) {
        if (midBefore[i] === midAfter[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1
        } else {
          const down = dp[nextRowOffset + j]
          const right = dp[rowOffset + j + 1]
          dp[rowOffset + j] = down >= right ? down : right
        }
      }
    }

    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (midBefore[i] === midAfter[j]) {
        ops.push({ type: 'same', text: midBefore[i] })
        i++
        j++
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        ops.push({ type: 'remove', text: midBefore[i] })
        i++
      } else {
        ops.push({ type: 'add', text: midAfter[j] })
        j++
      }
    }
    while (i < m) {
      ops.push({ type: 'remove', text: midBefore[i++] })
    }
    while (j < n) {
      ops.push({ type: 'add', text: midAfter[j++] })
    }
  }

  for (let i = before.length - suffix; i < before.length; i++) {
    ops.push({ type: 'same', text: before[i] })
  }

  return ops
}

export function summarizeLineDiff(ops: ReadonlyArray<LineDiffOp>): {
  added: number
  removed: number
} {
  let added = 0
  let removed = 0
  for (const op of ops) {
    if (op.type === 'add') added++
    else if (op.type === 'remove') removed++
  }
  return { added, removed }
}
