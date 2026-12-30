import { describe, expect, it, vi } from 'vitest'
import { closeMenu, parseNumber } from './dom'

describe('closeMenu', () => {
  it('fecha o menu e deixa o foco no botão dele', () => {
    const summary = { focus: vi.fn() }
    const menu = { removeAttribute: vi.fn(), querySelector: () => summary }
    closeMenu({ closest: () => menu } as unknown as Element)
    expect(menu.removeAttribute).toHaveBeenCalledWith('open')
    expect(summary.focus).toHaveBeenCalledOnce()
  })
})

describe('parseNumber', () => {
  it('aceita vírgula decimal e recusa texto inválido', () => {
    expect(['0,5', ' 12.25 ', '-3', '1e3'].map(parseNumber)).toEqual([0.5, 12.25, -3, 1000])
    expect(['', '  ', 'abc', '1,2,3', 'Infinity'].map(parseNumber)).toEqual([null, null, null, null, null])
  })
})
