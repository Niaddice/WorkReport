import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SKIN, normalizeSkinId, SKINS, toggleSkinMode } from '../src/lib/skins'

const CRITICAL_TOKENS = [
  '--skin-canvas',
  '--skin-surface',
  '--skin-border',
  '--skin-accent',
  '--skin-accent-fill',
  '--skin-accent-container',
  '--skin-subtle-strong',
  '--bg-frame',
  '--bg-island',
  '--bg-toolwindow',
  '--border-subtle',
  '--accent-primary',
  '--bg-selection-active',
  '--bg-selection-inactive',
  '--bg-frame-gradient',
  '--calendar-range-bg',
  '--calendar-range-bg-hover',
  '--calendar-range-text',
  '--calendar-range-lunar',
  '--calendar-range-edge-bg',
  '--calendar-range-edge-bg-hover',
  '--calendar-range-edge-text',
  '--calendar-range-dot',
  '--calendar-range-today-ring',
]

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function parseRootRules(css: string): Array<{ selector: string; vars: Record<string, string> }> {
  const cleaned = stripCssComments(css)
  const rules: Array<{ selector: string; vars: Record<string, string> }> = []
  const rulePattern = /([^{}]+)\{([^{}]+)\}/g
  for (const match of cleaned.matchAll(rulePattern)) {
    const selector = match[1].trim()
    const body = match[2]
    const vars: Record<string, string> = {}
    for (const decl of body.split(';')) {
      const colonIndex = decl.indexOf(':')
      if (colonIndex === -1) continue
      const prop = decl.slice(0, colonIndex).trim()
      const value = decl.slice(colonIndex + 1).trim()
      if (prop.startsWith('--') && value) {
        vars[prop] = value
      }
    }
    if (Object.keys(vars).length > 0) {
      rules.push({ selector, vars })
    }
  }
  return rules
}

function matchesSkinSelector(selector: string, skinId: string): boolean {
  return selector
    .split(',')
    .map((part) => part.trim())
    .some(
      (part) =>
        part === ':root' ||
        part === ':root[data-skin]' ||
        part === `:root[data-skin='${skinId}']` ||
        part === `:root[data-skin="${skinId}"]`,
    )
}

function extractVarReferences(value: string): string[] {
  const refs: string[] = []
  const pattern = /var\(\s*(--[a-zA-Z0-9_-]+)/g
  for (const match of value.matchAll(pattern)) {
    refs.push(match[1])
  }
  return refs
}

function assertNoCycles(vars: Record<string, string>, skinId: string): void {
  const state = new Map<string, 'visiting' | 'visited'>()

  const visit = (prop: string, chain: string[]): void => {
    const current = state.get(prop)
    if (current === 'visited') return
    if (current === 'visiting') {
      throw new Error(`CSS custom property cycle detected for skin "${skinId}": ${[...chain, prop].join(' -> ')}`)
    }
    const value = vars[prop]
    if (!value) return
    state.set(prop, 'visiting')
    for (const ref of extractVarReferences(value)) {
      if (ref in vars) {
        visit(ref, [...chain, prop])
      }
    }
    state.set(prop, 'visited')
  }

  for (const prop of Object.keys(vars)) {
    visit(prop, [])
  }
}

describe('skins.css token graph', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/skins.css'), 'utf8')
  const rules = parseRootRules(css)

  it.each(SKINS.map((skin) => skin.id))(
    'resolves all critical tokens without dependency cycles for skin "%s"',
    (skinId) => {
      const mergedVars: Record<string, string> = {}
      for (const rule of rules) {
        if (matchesSkinSelector(rule.selector, skinId)) {
          Object.assign(mergedVars, rule.vars)
        }
      }

      expect(() => assertNoCycles(mergedVars, skinId)).not.toThrow()

      for (const token of CRITICAL_TOKENS) {
        expect(mergedVars[token], `${token} missing for skin "${skinId}"`).toBeTruthy()
      }
    },
  )

  it('provides paired light and dark modes for every skin family and removes midnight/default', () => {
    expect(DEFAULT_SKIN).toBe('islands-light')
    expect(SKINS.some((s) => (s.id as string) === 'default' || (s.id as string) === 'midnight')).toBe(false)
    expect(normalizeSkinId('default')).toBe('islands-light')
    expect(normalizeSkinId('midnight')).toBe('islands-light')

    const families = new Set(SKINS.map((skin) => skin.family))
    for (const family of families) {
      const variants = SKINS.filter((skin) => skin.family === family)
      const light = variants.find((skin) => skin.mode === 'light')
      const dark = variants.find((skin) => skin.mode === 'dark')
      expect(light, `missing light mode for family ${family}`).toBeDefined()
      expect(dark, `missing dark mode for family ${family}`).toBeDefined()
      expect(toggleSkinMode(light!.id)).toBe(dark!.id)
      expect(toggleSkinMode(dark!.id)).toBe(light!.id)
    }
  })

  it('removes visible border token colors across every skin', () => {
    const resolveVar = (vars: Record<string, string>, name: string): string => {
      let current = vars[name] ?? ''
      for (let i = 0; i < 4; i++) {
        const match = current.match(/^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/)
        if (!match) break
        current = vars[match[1]!] ?? ''
      }
      return current
    }
    for (const skin of SKINS) {
      const mergedVars: Record<string, string> = {}
      for (const rule of rules) {
        if (matchesSkinSelector(rule.selector, skin.id)) {
          Object.assign(mergedVars, rule.vars)
        }
      }
      expect(resolveVar(mergedVars, '--skin-border')).toBe('transparent')
      expect(resolveVar(mergedVars, '--skin-accent-border')).toBe('transparent')
      expect(resolveVar(mergedVars, '--skin-danger-border')).toBe('transparent')
      expect(resolveVar(mergedVars, '--skin-warning-border')).toBe('transparent')
    }
  })
})
