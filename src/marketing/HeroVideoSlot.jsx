import { lazy, Suspense } from 'react';
import heroPoster from './media/hero-video-poster.webp';
import './heroVideo.css';

// F540: the hero video's code (and the Live TV control bar it reuses) is loaded on demand, so it stays out of the
// marketing pages' initial JavaScript (F502's budget). Until it arrives, the same 9:16 frame shows the still image.
const HeroVideo = lazy(() => import('./HeroVideo.jsx'));

export default function HeroVideoSlot({ className = '', ...props }) {
  const frame = (
    <div className={`mkt-hero-video ${className}`.trim()} aria-hidden="true">
      <img className="mkt-hero-video-el" src={heroPoster} alt="" />
    </div>
  );
  return (
    <Suspense fallback={frame}>
      <HeroVideo className={className} {...props} />
    </Suspense>
  );
}
