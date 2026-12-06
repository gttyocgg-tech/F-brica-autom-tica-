import { IS_PAGES_BUILD } from '../Router.tsx';
import { useT } from '../i18n/index.ts';
import { IconArrowUpRight, IconDiscord, IconGitHub, IconGlobe, Logo } from './icons.tsx';
import { AUTHOR, DOCS, REPO_URL } from './links.ts';
import { buttonClass, CONTAINER, cx, ExternalLink, Reveal, Section } from './ui.tsx';

export function Credits() {
  const t = useT();
  const links = [
    { href: AUTHOR.site, label: t('landing.credits.site'), sub: 'vitormenoli.com', icon: <IconGlobe size={18} /> },
    { href: AUTHOR.github, label: 'GitHub', sub: '@vitormenoli', icon: <IconGitHub size={18} /> },
    { href: AUTHOR.discord, label: t('landing.credits.discord'), sub: 'discord.gg/bMq8GC7dJV', icon: <IconDiscord size={18} /> },
  ];
  return (
    <Section id="credits" index="07" kicker={t('landing.credits.kicker')} title={t('landing.credits.title')}>
      <div className="grid gap-10 lg:grid-cols-[1.2fr_1fr] lg:gap-16">
        <Reveal>
          <p className="max-w-xl text-base leading-relaxed text-ink-300 sm:text-lg">{t('landing.credits.body')}</p>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-ink-300">{t('landing.credits.contribute')}</p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <ExternalLink href={REPO_URL} className={buttonClass('primary')}>
              <IconGitHub size={17} />
              {t('landing.credits.star')}
            </ExternalLink>
            <ExternalLink href={DOCS.contributing} className={buttonClass('secondary')}>
              {t('landing.credits.contributing')}
              <IconArrowUpRight size={15} />
            </ExternalLink>
          </div>
        </Reveal>
        <Reveal>
          <ul className="space-y-3">
            {links.map((l) => (
              <li key={l.href}>
                <ExternalLink
                  href={l.href}
                  className="group flex items-center gap-4 rounded-lg border border-ink-700 p-4 transition-colors hover:border-brand/40 hover:bg-ink-900"
                >
                  <span className="inline-flex size-10 items-center justify-center rounded-md bg-ink-800 text-ink-200 group-hover:text-brand">{l.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-ink-100">{l.label}</span>
                    <span className="block truncate font-mono text-xs text-ink-400">{l.sub}</span>
                  </span>
                  <IconArrowUpRight size={16} className="text-ink-500 group-hover:text-brand" />
                </ExternalLink>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </Section>
  );
}

export function Footer() {
  const t = useT();
  const links = [
    { href: REPO_URL, label: 'GitHub' },
    { href: DOCS.license, label: t('landing.footer.license') },
    { href: DOCS.privacy, label: t('landing.footer.privacy') },
    { href: DOCS.security, label: t('landing.footer.security') },
    { href: DOCS.changelog, label: t('landing.footer.changelog') },
    { href: DOCS.attributions, label: t('landing.footer.attributions') },
  ];
  return (
    <footer className="border-t border-ink-800">
      <div className={cx(CONTAINER, 'py-12')}>
        <div className="flex flex-col gap-8 md:flex-row md:items-start md:justify-between">
          <div className="max-w-md">
            <div className="flex items-center gap-2.5">
              <Logo size={22} />
              <span className="font-semibold tracking-tight text-ink-100">Agent Office 3D</span>
              <span className="font-mono text-xs text-ink-400">v{__APP_VERSION__}</span>
            </div>
            <p className="mt-3 text-sm text-ink-400">
              {t('landing.footer.madeBy')}{' '}
              <ExternalLink href={AUTHOR.site} className="text-ink-200 underline-offset-4 hover:text-brand hover:underline">
                {AUTHOR.name}
              </ExternalLink>
              . {t('landing.footer.mit')}
            </p>
            {IS_PAGES_BUILD && <p className="mt-2 font-mono text-xs text-ink-400">{t('landing.footer.pagesBuild')}</p>}
          </div>
          <nav aria-label={t('landing.footer.navLabel')}>
            <ul className="grid grid-cols-2 gap-x-8 gap-y-2 sm:grid-cols-3">
              {links.map((l) => (
                <li key={l.href}>
                  <ExternalLink href={l.href} className="text-sm text-ink-400 transition-colors hover:text-ink-100">
                    {l.label}
                  </ExternalLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <p className="mt-10 border-t border-ink-800 pt-6 text-xs leading-relaxed text-ink-400">{t('landing.footer.disclaimer')}</p>
      </div>
    </footer>
  );
}
