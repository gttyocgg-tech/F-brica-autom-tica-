// @vitest-environment jsdom
/**
 * Keyboard and screen-reader behaviour of the app shell: radio-group keyboard model, arrow keys
 * vs. camera shortcuts, focus return for popovers/panels, the modal drawer and live regions.
 */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSnapshot } from '../../shared/protocol.ts';
import { useOfficeStore } from '../state/store.ts';
import { DetailPanel } from './DetailPanel.tsx';
import { OfflineOverlay } from './OfflineOverlay.tsx';
import { Sidebar } from './Sidebar.tsx';
import { TopBar } from './TopBar.tsx';
import { nextEnabledIndex, Segmented } from './ui.tsx';
import { arrowKeysPanCamera, useKeyboardShortcuts } from './useKeyboardShortcuts.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function agent(over: Partial<AgentSnapshot> & Pick<AgentSnapshot, 'key' | 'sessionId'>): AgentSnapshot {
  return {
    provider: 'claude-code',
    kind: 'main',
    shortId: 'x',
    name: 'Ada',
    color: '#77DD77',
    deskIndex: 0,
    state: 'working',
    stateSince: 0,
    createdAt: 0,
    lastEventAt: 0,
    toolCount: 0,
    errorCount: 0,
    recent: [],
    simulated: false,
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;

function render(node: React.ReactNode) {
  act(() => root.render(node));
}

function key(target: Element, k: string, init: KeyboardEventInit = {}) {
  const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(ev);
  });
  return ev;
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const s = useOfficeStore.getState();
  s.clearAll();
  s.updateSettings({ locale: 'en' });
  s.setConnection({ mode: 'live', status: 'open', attempts: 0, nextRetryAt: undefined, providers: [] });
  useOfficeStore.setState({ cameraCommand: null });
  s.upsertAgent(agent({ key: 'c:s1', sessionId: 's1', name: 'Ada', projectName: 'shop' }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('Segmented (radio group)', () => {
  function Harness({ onChange }: { onChange?: (v: string) => void }) {
    const [value, setValue] = useState('b');
    return (
      <Segmented
        label="Pick"
        value={value}
        onChange={(v) => {
          onChange?.(v);
          setValue(v);
        }}
        options={[
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
          { value: 'c', label: 'C', disabled: true },
        ]}
      />
    );
  }
  const radios = () => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];

  it('has a single tab stop on the checked option', () => {
    render(<Harness />);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    expect(radios()[2].getAttribute('aria-disabled')).toBe('true');
  });

  it('arrow keys move focus and select, skipping disabled options, without reaching the camera', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    radios()[1].focus();
    const ev = key(radios()[1], 'ArrowRight');
    expect(ev.defaultPrevented).toBe(true);
    // 'c' is disabled, so ArrowRight wraps to 'a'.
    expect(onChange).toHaveBeenLastCalledWith('a');
    expect(document.activeElement).toBe(radios()[0]);
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    key(radios()[0], 'ArrowLeft');
    expect(onChange).toHaveBeenLastCalledWith('b');
    expect(useOfficeStore.getState().cameraCommand).toBeNull();
  });

  it('nextEnabledIndex wraps and skips disabled entries', () => {
    expect(nextEnabledIndex([false, false, true], 1, 1)).toBe(0);
    expect(nextEnabledIndex([false, false, true], 0, -1)).toBe(1);
    expect(nextEnabledIndex([true, true], 0, 1)).toBe(-1);
  });
});

describe('arrow keys vs. camera shortcuts', () => {
  function Shortcuts() {
    useKeyboardShortcuts({ toggleSidebar: () => {}, toggleFullscreen: () => {}, onEscape: () => {} });
    return (
      <>
        <aside id="office-sidebar">
          <button type="button">row</button>
        </aside>
        <main>
          <button type="button">camera</button>
        </main>
      </>
    );
  }

  it('pans only from the page or the office area', () => {
    render(<Shortcuts />);
    const [row, cam] = [...container.querySelectorAll('button')];
    expect(arrowKeysPanCamera(document.body)).toBe(true);
    expect(arrowKeysPanCamera(cam)).toBe(true);
    expect(arrowKeysPanCamera(row)).toBe(false);

    const onRow = key(row, 'ArrowDown');
    expect(onRow.defaultPrevented).toBe(false); // the list keeps its native scrolling
    expect(useOfficeStore.getState().cameraCommand).toBeNull();

    const onCam = key(cam, 'ArrowDown');
    expect(onCam.defaultPrevented).toBe(true);
    expect(useOfficeStore.getState().cameraCommand).toMatchObject({ type: 'panDown' });
  });

  it('letter shortcuts still work from a focused button', () => {
    render(<Shortcuts />);
    const row = container.querySelector('button')!;
    key(row, 'r');
    expect(useOfficeStore.getState().cameraCommand).toMatchObject({ type: 'reset' });
  });
});

describe('focus return', () => {
  it('DetailPanel gives focus back to the control that opened it', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    useOfficeStore.getState().select('c:s1');
    render(<DetailPanel onClose={() => {}} />);
    expect(document.activeElement?.id).toBe('agent-detail-title');
    render(null);
    expect(document.activeElement).toBe(opener);
  });

  it('settings popover returns focus to the settings button when closed', () => {
    const fullscreen = { supported: false, active: false, toggle: () => {} };
    function Bar() {
      const [menu, setMenu] = useState<'settings' | 'liveInfo' | null>(null);
      return <TopBar mode="live" sidebarOpen={false} onToggleSidebar={() => {}} openMenu={menu} setOpenMenu={setMenu} fullscreen={fullscreen} />;
    }
    render(<Bar />);
    const settingsBtn = container.querySelector<HTMLButtonElement>('button[aria-controls="office-settings"]')!;
    settingsBtn.focus();
    act(() => settingsBtn.click());
    const dialog = container.querySelector('#office-settings')!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    act(() => dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    expect(container.querySelector('#office-settings')).toBeNull();
    expect(document.activeElement).toBe(settingsBtn);
  });
});

describe('sidebar drawer', () => {
  it('is a modal dialog that keeps Tab inside and returns focus on close', () => {
    const toggle = document.createElement('button');
    document.body.appendChild(toggle);
    toggle.focus();
    function Drawer() {
      const [open, setOpen] = useState(true);
      return <Sidebar mode="live" open={open} docked={false} onClose={() => setOpen(false)} />;
    }
    render(<Drawer />);
    const drawer = container.querySelector('#office-sidebar')!;
    expect(drawer.getAttribute('role')).toBe('dialog');
    expect(drawer.getAttribute('aria-modal')).toBe('true');
    expect(drawer.contains(document.activeElement)).toBe(true);

    const focusables = [...drawer.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')].filter(
      (el) => el.tabIndex >= 0 && !el.hasAttribute('disabled'),
    );
    const last = focusables[focusables.length - 1];
    last.focus();
    const tab = key(last, 'Tab');
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(focusables[0]);
    const back = key(focusables[0], 'Tab', { shiftKey: true });
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    act(() => drawer.querySelector<HTMLButtonElement>('button[aria-label="Hide sidebar"]')!.click());
    expect(container.querySelector('#office-sidebar')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('is not modal when docked', () => {
    render(<Sidebar mode="live" open docked onClose={() => {}} />);
    expect(container.querySelector('#office-sidebar')!.getAttribute('role')).toBeNull();
  });
});

describe('live regions', () => {
  it('the connection status region holds only the status word, not the countdown', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    useOfficeStore.getState().setConnection({ status: 'reconnecting', nextRetryAt: Date.now() + 8000 });
    const fullscreen = { supported: false, active: false, toggle: () => {} };
    render(<TopBar mode="live" sidebarOpen={false} onToggleSidebar={() => {}} openMenu={null} setOpenMenu={() => {}} fullscreen={fullscreen} />);
    const status = container.querySelector('[role="status"]')!;
    expect(status.textContent).toBe('Reconnecting…');
    expect(container.textContent).toContain('Reconnecting in 8s');
    act(() => vi.advanceTimersByTime(3000));
    expect(container.textContent).toContain('Reconnecting in 5s');
    expect(container.querySelector('[role="status"]')!.textContent).toBe('Reconnecting…');
  });

  it('the offline card is a non-modal region with a single alert and no live countdown', () => {
    useOfficeStore.getState().setConnection({ status: 'offline', nextRetryAt: Date.now() + 4000, attempts: 2 });
    render(<OfflineOverlay onDismiss={() => {}} />);
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.querySelector('section[role="region"]')?.getAttribute('aria-labelledby')).toBe('offline-title');
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    // Only the copy button's one-shot confirmation remains a live region.
    expect([...container.querySelectorAll('[aria-live]')].every((el) => el.closest('button'))).toBe(true);
  });
});
