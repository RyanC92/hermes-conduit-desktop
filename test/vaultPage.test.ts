// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async () => ({}),
    rpc: async (method: string) =>
      method === 'vault.sources' ? { sources: [{ name: 'bitwarden', display_name: 'Bitwarden', installed: true, enabled: true, unlocked: false }] } : { items: [] }
  }
}))

let VaultPage: ComponentType<{ bots: { name: string; title: string }[]; profile: string; onBack: () => void }>
beforeAll(async () => {
  // Renderer TSX is checked separately from the node test project.
  const path = '../src/renderer/src/components/VaultPage.tsx'
  ;({ VaultPage } = await import(/* @vite-ignore */ path))
})

let cleanup: (() => void) | undefined
afterEach(() => {
  cleanup?.()
  vi.unstubAllGlobals()
})

it('another bot picked closes the forms, so nothing typed for one goes to the other', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  cleanup = () => {
    act(() => root.unmount())
    host.remove()
  }
  const bots = [{ name: 'default', title: 'Ada' }, { name: 'sage', title: 'Sage' }]
  await act(async () => root.render(createElement(VaultPage, { bots, profile: 'default', onBack: () => {} })))
  const click = (label: string) =>
    act(async () => [...document.querySelectorAll<HTMLElement>('button, [role="option"]')].find(b => b.textContent?.trim() === label)!.click())
  await click('Add a login, card or address')
  await click('Unlock')
  expect(host.querySelectorAll('.vault-form')).toHaveLength(2)
  await act(async () => host.querySelector<HTMLElement>('.pulse-head [aria-label="Bot"]')!.click())
  await click('Sage')
  expect(host.textContent).toContain('For the Sage profile.')
  expect(host.querySelectorAll('.vault-form')).toHaveLength(0)
})
