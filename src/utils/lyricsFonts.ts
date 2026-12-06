let fontsLoaded = false;

const LYRICS_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,100..1000;1,9..40,100..1000&family=Inter:ital,opsz,wght@0,14..32,100..900;1,14..32,100..900&family=Lexend:wght@100..900&family=Nunito:ital,wght@0,200..1000;1,200..1000&family=Outfit:wght@100..900&family=Plus+Jakarta+Sans:ital,wght@0,200..800;1,200..800&family=Poppins:ital,wght@0,100;0,200;0,300;0,400;0,500;0,600;0,700;0,800;0,900;1,100;1,200;1,300;1,400;1,500;1,600;1,700;1,800;1,900&display=swap';

/**
 * Lazily injects the Google Fonts stylesheet for customizable lyrics typography
 * so initial app startup does not download 7 variable font families upfront.
 */
export function ensureLyricsFontsLoaded(): void {
  if (fontsLoaded || typeof document === 'undefined') return;
  fontsLoaded = true;

  if (document.querySelector('link[data-prism-lyrics-fonts]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = LYRICS_FONTS_HREF;
  link.setAttribute('data-prism-lyrics-fonts', 'true');
  document.head.appendChild(link);
}
