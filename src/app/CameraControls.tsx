import { useT } from '../i18n/index.ts';
import { useOfficeStore } from '../state/store.ts';
import { IconChat, IconChevron, IconFolder, IconFollow, IconHome, IconMinus, IconPlus, IconRotateLeft, IconRotateRight } from './icons.tsx';
import { cx, IconButton } from './ui.tsx';

/** Bottom-right camera cluster. Dispatches store camera commands consumed by the 3D scene. */
export function CameraControls({ className, onOpenFolders, onOpenChat, onOpenProduction }: { className?: string; onOpenFolders?: () => void; onOpenChat?: () => void; onOpenProduction?: () => void }) {
  const t = useT();
  const camera = useOfficeStore((s) => s.camera);
  const selectedKey = useOfficeStore((s) => s.selectedKey);
  const followKey = useOfficeStore((s) => s.followKey);
  const follow = useOfficeStore((s) => s.follow);
  const following = followKey !== null;

  const onFollow = () => {
    if (following) follow(null);
    else if (selectedKey) follow(selectedKey);
  };

  return (
    <div
      role="toolbar"
      aria-label={t('app.camera.label')}
      className={cx('pointer-events-auto flex items-end gap-2', className)}
    >
      {/* D-pad (hidden on phones: touch gestures pan there) */}
      <div className="hidden grid-cols-3 grid-rows-3 gap-1 sm:grid" aria-label={t('app.camera.pan')} role="group">
        <span />
        <IconButton label={t('app.camera.panUp')} shortcut="↑" onClick={() => camera('panUp')}>
          <IconChevron dir="up" />
        </IconButton>
        <span />
        <IconButton label={t('app.camera.panLeft')} shortcut="←" onClick={() => camera('panLeft')}>
          <IconChevron dir="left" />
        </IconButton>
        <IconButton label={t('app.camera.reset')} shortcut="R" onClick={() => camera('reset')}>
          <IconHome />
        </IconButton>
        <IconButton label={t('app.camera.panRight')} shortcut="→" onClick={() => camera('panRight')}>
          <IconChevron dir="right" />
        </IconButton>
        <span />
        <IconButton label={t('app.camera.panDown')} shortcut="↓" onClick={() => camera('panDown')}>
          <IconChevron dir="down" />
        </IconButton>
        <span />
      </div>

      <div className="flex flex-col gap-1">
        {onOpenChat && (
          <IconButton label="Conversar com os agentes" onClick={onOpenChat}>
            <IconChat />
          </IconButton>
        )}
        {onOpenProduction && (
          <IconButton label="Produção de vídeos" onClick={onOpenProduction}>
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="M10 9.5v5l4.5-2.5z" />
            </svg>
          </IconButton>
        )}
        {onOpenFolders && (
          <IconButton label="Pastas dos agentes" onClick={onOpenFolders}>
            <IconFolder />
          </IconButton>
        )}
        <IconButton label={t('app.camera.zoomIn')} shortcut="+" onClick={() => camera('zoomIn')}>
          <IconPlus />
        </IconButton>
        <IconButton label={t('app.camera.zoomOut')} shortcut="−" onClick={() => camera('zoomOut')}>
          <IconMinus />
        </IconButton>
        <IconButton label={t('app.camera.rotateLeft')} shortcut="Q" onClick={() => camera('rotateLeft')}>
          <IconRotateLeft />
        </IconButton>
        <IconButton label={t('app.camera.rotateRight')} shortcut="E" onClick={() => camera('rotateRight')}>
          <IconRotateRight />
        </IconButton>
        <IconButton className="sm:hidden" label={t('app.camera.reset')} shortcut="R" onClick={() => camera('reset')}>
          <IconHome />
        </IconButton>
        <IconButton
          label={following ? t('app.camera.unfollow') : selectedKey ? t('app.camera.follow') : t('app.camera.followDisabled')}
          onClick={onFollow}
          disabled={!following && !selectedKey}
          active={following}
          pressed={following}
        >
          <IconFollow />
        </IconButton>
      </div>
    </div>
  );
}
