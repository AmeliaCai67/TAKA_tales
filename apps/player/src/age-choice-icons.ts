// Static SVG choice icon registry & 2.0 sticker image slot resolver.
// All icons are aria-hidden and contain no remote scripts.
const SVG_ATTRS = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

export const AGE_CHOICE_ICONS: Record<string, string> = {
  play: `<svg ${SVG_ATTRS}><circle cx="12" cy="12" r="9"/><polygon points="10,8 16,12 10,16" fill="currentColor" stroke="none"/></svg>`,

  "book-star": `<svg ${SVG_ATTRS}><path d="M4.5 6.5 C7.5 5.5 10 6 12 7.5 C14 6 16.5 5.5 19.5 6.5 V18 C16.5 17 14 17.5 12 19 C10 17.5 7.5 17 4.5 18 Z"/><path d="M12 7.5 V19"/><path d="M17.5 3.5 L18.2 5 L19.8 5.5 L18.2 6 L17.5 7.5 L16.8 6 L15.2 5.5 L16.8 5 Z" fill="currentColor" stroke="none"/></svg>`,

  // Taka swimming upward: square body + single eye + propeller, angled up.
  "swim-up": `<svg ${SVG_ATTRS}><rect x="7.5" y="9" width="9" height="8" rx="1.5" transform="rotate(-20 12 13)"/><circle cx="12.5" cy="12.5" r="1.2" fill="currentColor" stroke="none"/><path d="M12 7 L12 4"/><path d="M10.5 5.5 L13.5 5.5"/><path d="M16.5 11 L19.5 9.5"/><path d="M16.8 13.5 L19.8 13"/><path d="M7.5 11 L5 10"/><path d="M7.2 13.5 L4.5 13.5"/></svg>`,

  coral: `<svg ${SVG_ATTRS}><path d="M12 20 V14"/><path d="M12 14 C12 11 10 10 7.5 9 C5.5 8 4.5 6 4.8 4"/><path d="M12 11.5 C12 9 13.5 8 15.2 7 C17 6 17.8 4.5 17.5 3"/><path d="M12 17 C10.5 17 9 16.2 7.8 14.8"/><circle cx="4.8" cy="4" r="0.6" fill="currentColor" stroke="none"/><circle cx="7.8" cy="14.8" r="0.6" fill="currentColor" stroke="none"/><circle cx="19.5" cy="2.5" r="0.9" fill="currentColor" stroke="none"/></svg>`,

  moon: `<svg ${SVG_ATTRS}><path d="M20 12 A8 8 0 1 1 12 4 A6.5 6.5 0 1 0 20 12 Z"/></svg>`,

  wind: `<svg ${SVG_ATTRS}><path d="M3.5 10 H12.5 A2 2 0 1 0 10.5 8"/><path d="M3.5 14 H14.5 A2.2 2.2 0 1 1 12.3 16.2"/><path d="M3.5 18 H9.5"/></svg>`,

  ear: `<svg ${SVG_ATTRS}><path d="M7.5 10.5 C7.5 7.2 9.8 5 12.6 5 C15.2 5 17 7 17 9.6 C17 11.4 15.8 12.6 14.4 13.7 C13.2 14.6 12.6 15.6 12.5 17 C12.4 18.2 11.4 19 10.2 19 C9.1 19 8.2 18.2 8.2 17"/><path d="M10.8 10.8 C10.8 9.4 11.8 8.5 13 8.5 C14.1 8.5 14.8 9.3 14.8 10.3"/><path d="M4.2 8.5 C3.2 10.2 3.2 12.8 4.2 14.5"/><path d="M6.4 9.8 C5.8 10.9 5.8 12.3 6.4 13.4"/></svg>`,

  battery: `<svg ${SVG_ATTRS}><rect x="5" y="9" width="12" height="7" rx="1.5"/><path d="M17 11.5 H18.5 V13.5 H17"/><path d="M8 12.5 L10.5 12.5" stroke-linecap="butt"/></svg>`,

  music: `<svg ${SVG_ATTRS}><path d="M8 17 V7 L17 5 V15"/><circle cx="6.5" cy="17.5" r="1.8" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.8" fill="currentColor" stroke="none"/></svg>`,

  restart: `<svg ${SVG_ATTRS}><path d="M18.5 12 A6.5 6.5 0 1 1 12 5.5"/><path d="M12 2 V6 L15.5 4.5"/><path d="M12 10.5 V16 L16 13.25"/></svg>`,

  // 2.0 极简星芒徽章（替代旧同心圆 ⊙）
  choice: `<svg ${SVG_ATTRS}><path d="M12 4.5 L14 9.5 L19.5 11.5 L14 13.5 L12 18.5 L10 13.5 L4.5 11.5 L10 9.5 Z" fill="currentColor" fill-opacity="0.18"/></svg>`,
};

/** Ch03 等新增插画键在贴纸图未就绪时，回退到已有且彼此不同的徽章，避免全部变成同一颗星。 */
const ICON_FALLBACK: Record<string, string> = {
  "green-blink": "battery",
  "old-screen": "book-star",
  "closed-door": "restart",
  "photo-frame": "moon",
  "rivet-gear": "play",
  "tired-battery": "battery",
  "miss-kid": "ear",
  "rest-bench": "coral",
  "paper-boat": "wind",
};

function resolveIconKey(name: string): string {
  if (Object.prototype.hasOwnProperty.call(AGE_CHOICE_ICONS, name)) return name;
  const mapped = ICON_FALLBACK[name];
  if (mapped && Object.prototype.hasOwnProperty.call(AGE_CHOICE_ICONS, mapped)) return mapped;
  return "choice";
}

export function ageChoiceIcon(name: string): string {
  const key = resolveIconKey(name);
  const svg = AGE_CHOICE_ICONS[key];
  return `<span class="age-choice-icon" data-icon="${key}">${svg}</span>`;
}

function stickerKey(storyId: string, sceneKey: string, choiceIndex: number, iconKey: string): string {
  if (iconKey && iconKey !== "choice") return iconKey.replace(/[^a-z0-9_-]/gi, "-");
  const safeStory = storyId.replace(/[^a-z0-9_-]/gi, "-");
  const safeScene = sceneKey.replace(/[^a-z0-9_-]/gi, "-");
  return `${safeStory}-${safeScene}-${choiceIndex}`;
}

export function resolveChoiceSticker(storyId: string, sceneKey: string, choiceIndex: number, iconKey: string): string {
  const base = (import.meta.env?.BASE_URL as string | undefined) || "/";
  const key = stickerKey(storyId, sceneKey, choiceIndex, iconKey);
  return `${base.replace(/\/?$/, "/")}assets/choice-stickers/${key}.webp`;
}

let stickerManifestPromise: Promise<Set<string>> | null = null;

function loadChoiceStickerManifest(base: string): Promise<Set<string>> {
  stickerManifestPromise ??= fetch(`${base}assets/choice-stickers/manifest.json`)
    .then(res => (res.ok ? res.json() : { files: [] }))
    .then(data => new Set<string>(Array.isArray(data?.files) ? data.files.filter((x: unknown) => typeof x === "string") : []))
    .catch(() => new Set<string>());
  return stickerManifestPromise;
}

export function resolveStickerFiles(key: string, files: Set<string>): { primary: string | null; fallback: string | null } {
  const webp = `${key}.webp`;
  const png = `${key}.png`;
  if (files.has(webp)) return { primary: webp, fallback: files.has(png) ? png : null };
  if (files.has(png)) return { primary: png, fallback: null };
  return { primary: null, fallback: null };
}

export function createChoiceStickerSlot(storyId: string, sceneKey: string, choiceIndex: number, iconKey: string): HTMLElement {
  const slot = document.createElement("span");
  slot.className = "choice-sticker-slot";
  slot.dataset.stickerTone = String(choiceIndex % 3);

  const key = resolveIconKey(iconKey);
  const badge = document.createElement("span");
  badge.className = "choice-sticker-badge";
  badge.setAttribute("aria-hidden", "true");
  badge.dataset.icon = key;
  badge.innerHTML = AGE_CHOICE_ICONS[key];
  slot.appendChild(badge);

  const base = (import.meta.env?.BASE_URL as string | undefined) || "/";
  const assetBase = `${base.replace(/\/?$/, "/")}assets/choice-stickers/`;
  const stickerKeyName = stickerKey(storyId, sceneKey, choiceIndex, iconKey);

  // 只加载清单里真实存在的贴纸文件，避免无图目录产生成批 .webp/.png 404；无贴纸时保留干净徽章。
  void loadChoiceStickerManifest(base).then(files => {
    if (!slot.isConnected) return;
    const { primary, fallback } = resolveStickerFiles(stickerKeyName, files);
    if (!primary) return;

    const img = document.createElement("img");
    img.className = "choice-sticker-img";
    img.width = 96;
    img.height = 96;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("load", () => {
      if (img.naturalWidth > 0) slot.classList.add("has-sticker-img");
    });
    img.addEventListener("error", () => {
      if (fallback && !img.dataset.pngTried) {
        img.dataset.pngTried = "1";
        img.src = assetBase + fallback;
        return;
      }
      img.remove();
    });
    img.src = assetBase + primary;
    slot.appendChild(img);
  });

  return slot;
}
