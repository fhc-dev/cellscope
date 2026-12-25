import { describe, expect, it } from 'vitest'
import {
  buildShareUrl,
  parseUrlState,
  serializeUrlState,
  type CellScopeUrlState,
} from '../urlState'

describe('URL State Deep-Linking (urlState.ts)', () => {
  it('round-trips full Field Analyzer state through serializeUrlState and parseUrlState', () => {
    const state: CellScopeUrlState = {
      tab: 'field',
      metric: 'sinr',
      fault: 'fault-ppol-55-61',
      sample: 55,
    }

    const qs = serializeUrlState(state)
    expect(qs).toBe('?tab=field&metric=sinr&fault=fault-ppol-55-61&sample=55')
    expect(parseUrlState(qs)).toEqual(state)
  })

  it('round-trips RF Simulator state and omits field-specific query params', () => {
    const qs = serializeUrlState({
      tab: 'simulator',
      metric: 'dl',
      fault: 'fault-cov-20-26',
      sample: 42,
    })

    expect(qs).toBe('?tab=simulator')
    expect(parseUrlState(qs)).toEqual({ tab: 'simulator' })
  })

  it('handles empty, missing-question-mark, and case-insensitive tab/metric inputs', () => {
    expect(parseUrlState('')).toEqual({})
    expect(parseUrlState('?')).toEqual({})
    expect(parseUrlState('tab=FIELD&metric=DL&fault=0&sample=0')).toEqual({
      tab: 'field',
      metric: 'dl',
      fault: '0',
      sample: 0,
    })
  })

  it('safely ignores invalid, negative, non-integer, or malformed query params', () => {
    const parsed = parseUrlState(
      '?tab=invalid&metric=rsrq&fault=../../etc/passwd&sample=-5',
    )
    expect(parsed).toEqual({})

    expect(parseUrlState('?sample=12.5&fault=bad%20space')).toEqual({})
    expect(parseUrlState('?sample=abc123')).toEqual({})
    expect(parseUrlState('?sample=999999999999')).toEqual({})
    expect(parseUrlState(`?fault=${'a'.repeat(80)}`)).toEqual({})
  })

  it('preserves GitHub Pages subpath, hash, and external query params in buildShareUrl', () => {
    const base = 'https://fhc-dev.github.io/cellscope/?utm_source=demo&tab=field&fault=old#section'
    const shared = buildShareUrl(base, {
      tab: 'field',
      metric: 'pci',
      fault: null,
      sample: 88,
    })

    expect(shared).toBe(
      'https://fhc-dev.github.io/cellscope/?utm_source=demo&tab=field&metric=pci&sample=88#section',
    )
  })
})
