/**
 * The live 3D part of the landing preview. Loaded lazily (React.lazy) so the
 * landing page's first paint never waits for three.js. While mounted it runs
 * the in-browser demo simulator (no network); unmounting stops it.
 */
import OfficeCanvas from '../office/OfficeCanvas.tsx';
import { useDataSource } from '../data/useDataSource.ts';

export default function PreviewStage() {
  useDataSource('demo');
  return <OfficeCanvas variant="preview" className="absolute inset-0 h-full w-full" />;
}
