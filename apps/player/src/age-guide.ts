// Session-only gesture hint. The first successful action hides the dot; scene DOM
// replacement clears the decoration. Nothing is written to localStorage.
import { currentAgePolicy } from "./age-band";

let gestureDismissed = false;

export function syncAgeGuide(): void {
    const guidance = currentAgePolicy().guidance;
    document.body.dataset.ageGuide = guidance;
    document.body.classList.toggle("age-guide-dismissed", gestureDismissed);
}

export function markAgeGuideUsed(): void {
    if (gestureDismissed) return;
    gestureDismissed = true;
    document.body.classList.add("age-guide-dismissed");
}

document.addEventListener("taka-age-band-change", syncAgeGuide);
syncAgeGuide();
