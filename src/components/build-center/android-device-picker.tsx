import { useState } from "react";
import { Loader2, Search, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AndroidCustomProfile, AndroidTestDevices, AndroidTestImage } from "@/core/bridge/types";

const categories = [
  ["all", "Tous les appareils"], ["existing", "Déjà créés"], ["favorites", "Favoris"],
  ["compact", "Compacts"], ["phone", "Standards"], ["large", "Grands écrans"],
  ["foldable", "Pliables"], ["tablet", "Tablettes"],
];
const favoriteKey = "apppublisher.android-device-favorites";
const field = "w-full rounded-md border bg-background px-3 py-2 text-sm";
export const defaultCustom: AndroidCustomProfile = { form: "phone", width: 1080, height: 2400, density: 420, ramMb: 2048 };
export function validCustom(spec: AndroidCustomProfile) {
  return [spec.width, spec.height, spec.density, spec.ramMb].every(Number.isSafeInteger) &&
    spec.width >= 480 && spec.width <= 2560 && spec.height >= 640 && spec.height <= 3200 &&
    spec.width * spec.height <= 8000000 && spec.density >= 120 && spec.density <= 640 &&
    spec.ramMb >= 1024 && spec.ramMb <= 4096 && spec.ramMb % 256 === 0;
}
function readFavorites(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(favoriteKey) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 300) : [];
  } catch { return []; }
}
function imageLabel(image: AndroidTestImage) {
  const versions: Record<number, string> = { 29: "10", 30: "11", 31: "12", 32: "12L", 33: "13", 34: "14", 35: "15", 36: "16" };
  return `${versions[image.api] ? "Android " + versions[image.api] + " · " : ""}API ${image.api} · ${image.tag === "google_apis_playstore" ? "Play Store" : "Google APIs"} · ${image.installed ? "Installé" : "À télécharger"}`;
}
export function AndroidDevicePicker({ devices, selection, onSelection, custom, onCustom, imageId, onImage, disabled, loadingImages, onListImages }: {
  devices: AndroidTestDevices; selection: string; onSelection: (value: string) => void;
  custom: AndroidCustomProfile; onCustom: (value: AndroidCustomProfile) => void;
  imageId: string; onImage: (value: string) => void; disabled: boolean; loadingImages: boolean; onListImages: () => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [favorites, setFavorites] = useState(readFavorites);
  const choices = [
    ...devices.devices.map((name) => ({ value: "existing:" + name, label: name, category: "existing" })),
    ...devices.profiles.map((profile) => ({
      value: "profile:" + profile.id,
      label: profile.label + (profile.manufacturer && !profile.label.toLowerCase().includes(profile.manufacturer.toLowerCase()) ? " · " + profile.manufacturer : ""),
      category: profile.category ?? "phone",
    })),
    ...(devices.customAvailable ? [{ value: "custom:custom", label: "Format personnalisé…", category: "custom" }] : []),
  ];
  const filtered = choices.filter((choice) =>
    (category === "all" || (category === "favorites" ? favorites.includes(choice.value) : choice.category === category)) &&
    choice.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const selected = choices.find((choice) => choice.value === selection);
  const selectedOutsideFilter = selected && !filtered.some((choice) => choice.value === selection);
  const isNew = selection.startsWith("profile:") || selection === "custom:custom";
  const isFavorite = favorites.includes(selection);
  function toggleFavorite() {
    const next = isFavorite ? favorites.filter((item) => item !== selection) : [...favorites, selection].slice(-300);
    setFavorites(next);
    try { window.localStorage.setItem(favoriteKey, JSON.stringify(next)); } catch { /* Favorites remain available for this session. */ }
  }
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="android-test-device" className="text-sm font-medium">Appareil virtuel</label>
        <span className="text-xs text-muted-foreground">{devices.profiles.length} modèles · {devices.devices.length} créés</span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <input aria-label="Rechercher un modèle" placeholder="Rechercher un modèle…" className={field + " pl-9"} value={query} disabled={disabled} onChange={(event) => setQuery(event.target.value)} />
        </div>
        <select aria-label="Filtrer les appareils" className={field} value={category} disabled={disabled} onChange={(event) => setCategory(event.target.value)}>
          {categories.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      <div className="flex gap-2">
        <select id="android-test-device" className={field + " min-w-0"} value={selection} disabled={disabled} onChange={(event) => onSelection(event.target.value)}>
          {!selected && <option value="">Choisir un appareil</option>}
          {selectedOutsideFilter && <option value={selection}>{selected.label} (sélection actuelle)</option>}
          {filtered.some((choice) => choice.category === "existing") && <optgroup label="Appareils déjà créés">
            {filtered.filter((choice) => choice.category === "existing").map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </optgroup>}
          {filtered.some((choice) => choice.category !== "existing" && choice.category !== "custom") && <optgroup label="Modèles à créer ou réutiliser">
            {filtered.filter((choice) => choice.category !== "existing" && choice.category !== "custom").map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </optgroup>}
          {filtered.filter((choice) => choice.category === "custom").map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
        <Button type="button" variant="outline" size="icon" disabled={disabled || !selected || selection === "custom:custom"} onClick={toggleFavorite}
          aria-label={isFavorite ? "Retirer des favoris" : "Ajouter aux favoris"} aria-pressed={isFavorite} title={isFavorite ? "Retirer des favoris" : "Ajouter aux favoris"}>
          <Star className={isFavorite ? "h-4 w-4 fill-current text-amber-500" : "h-4 w-4"} />
        </Button>
      </div>
      {!filtered.length && <p className="text-xs text-muted-foreground" role="status">Aucun appareil ne correspond aux filtres.</p>}
      {devices.catalogHint && <p className="text-xs text-muted-foreground">{devices.catalogHint}</p>}
      {devices.dynamicCatalog && <p className="text-xs text-muted-foreground">Modèles fournis par votre SDK Android. Les tailles et catégories aident à tester l’affichage, pas les interfaces propriétaires des fabricants.</p>}
      {selection === "custom:custom" && <div className="space-y-2 border-t pt-3">
        <label className="block text-sm font-medium" htmlFor="android-custom-form">Format personnalisé</label>
        <select id="android-custom-form" className={field} value={custom.form} disabled={disabled} onChange={(event) => onCustom(event.target.value === "tablet" ? { form: "tablet", width: 1600, height: 2560, density: 320, ramMb: 3072 } : { ...defaultCustom })}>
          <option value="phone">Téléphone</option><option value="tablet">Tablette</option>
        </select>
        <div className="grid grid-cols-2 gap-2">
          {([
            ["width", "Largeur (px)", 480, 2560, 1], ["height", "Hauteur (px)", 640, 3200, 1],
            ["density", "Densité (dpi)", 120, 640, 1], ["ramMb", "Mémoire (Mo)", 1024, 4096, 256],
          ] as const).map(([key, label, min, max, step]) => <label key={key} className="space-y-1 text-xs">
            <span>{label}</span>
            <input type="number" className={field} value={custom[key] || ""} min={min} max={max} step={step} disabled={disabled} onChange={(event) => onCustom({ ...custom, [key]: Number(event.target.value) })} />
          </label>)}
        </div>
        {!validCustom(custom) && <p className="text-xs text-danger" role="alert">Vérifiez les dimensions (8 millions de pixels maximum), la densité et la mémoire (1 à 4 Go par pas de 256 Mo).</p>}
      </div>}
      {isNew && devices.profilesReady !== false && <div className="space-y-2 border-t pt-3">
        <label htmlFor="android-test-image" className="text-sm font-medium">Version Android</label>
        <select id="android-test-image" className={field} value={imageId} disabled={disabled || loadingImages} onChange={(event) => onImage(event.target.value)}>
          <option value="">Automatique — réutiliser une image compatible</option>
          {(devices.images ?? []).map((image) => <option key={image.id} value={image.id}>{imageLabel(image)}</option>)}
        </select>
        <Button type="button" size="sm" variant="outline" disabled={disabled || loadingImages} onClick={onListImages}>
          {loadingImages && <Loader2 className="h-4 w-4 animate-spin" />}
          {loadingImages ? "Recherche des versions…" : "Voir les autres versions Android"}
        </Button>
      </div>}
      {!isNew && selected && <p className="text-xs text-muted-foreground">Cet appareil conserve sa version Android actuelle. Choisissez un nouveau modèle pour sélectionner une autre version.</p>}
    </div>
  );
}
