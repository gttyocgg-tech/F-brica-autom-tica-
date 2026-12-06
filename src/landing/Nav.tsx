import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { goToLanding, goToOffice, IS_PAGES_BUILD } from '../Router.tsx';
import { useT } from '../i18n/index.ts';
import { useOfficeStore, type Locale } from '../state/store.ts';
import { IconClose, IconGitHub, IconMenu, Logo } from './icons.tsx';
import { REPO_URL } from './links.ts';
import { buttonClass, cx, ExternalLink } from './ui.tsx';

export const NAV_SECTIONS = [
  { id: 'features', key: 'landing.nav.features' },
  { id: 'how-it-works', key: 'landing.nav.how' },
  { id: 'install', key: 'landing.nav.install' },
  { id: 'claude-code', key: 'landing.nav.claude' },
  { id: 'faq', key: 'landing.nav.faq' },
  { id: 'roadmap', key: 'landing.nav.roadmap' },
] as const;

/**
 * Anchor clicks: the Router scrolls on hashchange; when the hash is already the
 * same (second click) no event fires, so scroll manually in that case.
 */
export function onAnchorClick(e: MouseEvent<HTMLAnchorElement>, id: string, after?: () => void): void {
  after?.();
  if (window.location.hash === `#${id}`) {
    e.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

export function LanguageToggle({ className }: { className?: string }) {
  const t = useT();
  const locale = useOfficeStore((s) => s.settings.locale);
  const updateSettings = useOfficeStore((s) => s.updateSettings);
  const options: { id: Locale; label: string; name: string }[] = [
    { id: 'en', label: 'EN', name: 'English' },
    { id: 'pt-BR', label: 'PT-BR', name: 'Português (Brasil)' },
  ];
  return (
    <div role="group" aria-label={t('landing.nav.language')} className={cx('flex rounded-md border border-ink-700 p-0.5', className)}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          lang={o.id}
          aria-pressed={locale === o.id}
          aria-label={o.name}
          title={o.name}
          onClick={() => updateSettings({ locale: o.id })}
          className={cx(
            'rounded px-2 py-1 font-mono text-[11px] tracking-wide transition-colors',
            locale === o.id ? 'bg-ink-700 text-brand' : 'text-ink-400 hover:text-ink-100',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Nav() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Mobile menu: close on Escape / outside click / desktop resize.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (panelRef.current?.contains(target) || toggleRef.current?.contains(target))) return;
      setOpen(false);
    };
    const mql = window.matchMedia?.('(min-width: 1024px)');
    const onMql = () => mql?.matches && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    mql?.addEventListener?.('change', onMql);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
      mql?.removeEventListener?.('change', onMql);
    };
  }, [open]);

  return (
    <header
      className={cx(
        'sticky top-0 z-50 border-b transition-colors duration-200',
        scrolled || open ? 'border-ink-800 bg-ink-950/90 backdrop-blur-md' : 'border-transparent bg-ink-950/0',
      )}
    >
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
        className="sr-only rounded bg-brand px-3 py-2 text-sm font-medium text-ink-950 focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        {t('landing.nav.skip')}
      </a>
      <nav aria-label={t('landing.nav.label')} className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-5 sm:px-8">
        <a
          href="#/"
          onClick={(e) => {
            e.preventDefault();
            setOpen(false);
            goToLanding();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="flex shrink-0 items-center gap-2.5 rounded-md py-1"
          aria-label={t('landing.nav.home')}
        >
          <Logo size={26} />
          <span className="font-semibold tracking-tight text-ink-100">Agent Office 3D</span>
        </a>

        <ul className="ml-6 hidden items-center gap-1 lg:flex">
          {NAV_SECTIONS.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                onClick={(e) => onAnchorClick(e, s.id)}
                className="rounded-md px-2.5 py-1.5 text-sm text-ink-300 transition-colors hover:text-ink-100"
              >
                {t(s.key)}
              </a>
            </li>
          ))}
        </ul>

        <div className="ml-auto flex items-center gap-2">
          <div className="hidden sm:block">
            <LanguageToggle />
          </div>
          {!IS_PAGES_BUILD && (
            <div className="hidden md:block">
              <button type="button" onClick={() => goToOffice('live')} className={buttonClass('secondary', 'px-3 py-1.5')}>
                {t('landing.nav.openOffice')}
              </button>
            </div>
          )}
          <ExternalLink
            href={REPO_URL}
            className="inline-flex size-9 items-center justify-center rounded-md text-ink-300 transition-colors hover:bg-ink-800 hover:text-ink-100"
            aria-label={`${t('landing.nav.github')} (${t('landing.a11y.newTab')})`}
            title="GitHub"
          >
            <IconGitHub size={19} />
          </ExternalLink>
          <button
            ref={toggleRef}
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-md text-ink-200 hover:bg-ink-800 lg:hidden"
            aria-expanded={open}
            aria-controls="landing-mobile-menu"
            aria-label={open ? t('landing.nav.closeMenu') : t('landing.nav.openMenu')}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <IconClose size={20} /> : <IconMenu size={20} />}
          </button>
        </div>
      </nav>

      <div
        id="landing-mobile-menu"
        ref={panelRef}
        hidden={!open}
        className="border-t border-ink-800 bg-ink-950/95 backdrop-blur-md lg:hidden"
      >
        <ul className="mx-auto flex max-w-6xl flex-col px-5 py-3 sm:px-8">
          {NAV_SECTIONS.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                onClick={(e) => onAnchorClick(e, s.id, () => setOpen(false))}
                className="flex items-center justify-between rounded-md px-2 py-3 text-base text-ink-200 hover:bg-ink-900 hover:text-ink-100"
              >
                {t(s.key)}
                <span className="font-mono text-xs text-ink-400">#{s.id}</span>
              </a>
            </li>
          ))}
          <li className={cx('mt-2 flex flex-wrap items-center gap-3 border-t border-ink-800 px-2 pt-4 pb-2', IS_PAGES_BUILD && 'sm:hidden')}>
            <div className="sm:hidden">
              <LanguageToggle />
            </div>
            {!IS_PAGES_BUILD && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  goToOffice('live');
                }}
                className={buttonClass('secondary', 'px-3 py-1.5')}
              >
                {t('landing.nav.openOffice')}
              </button>
            )}
          </li>
        </ul>
      </div>
    </header>
  );
}
