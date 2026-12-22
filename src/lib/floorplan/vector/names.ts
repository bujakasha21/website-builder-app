/** Room names of the architect's stamps and what they are, in one place for stamps, flats and the pipeline. */

/**
 * Stamp names the plan knows. Other names are read by the stamp's layout (`readStamps`), keep their printed name and
 * count in the flat's m² but not in its rooms.
 */
export const NAME = /^(Zimmer|Schlafzimmer|Kinderzimmer|Schlafen|Küche|Kochen|Wohnküche|Essen|Wohnen|Wohnen \/ Essen|Wohnzimmer|Gang|Korridor|Entrée|Diele|Flur|Vorplatz|Wc\/Du|WC|Du\/WC|Bad|Bad\/WC|Dusche|Dusche\/WC|Reduit|Abstellraum|Balkon|Loggia|Terrasse|Sitzplatz|Büro|Arbeiten)$/i;
export const known = (name: string): boolean => NAME.test(name.trim());
/** A known name of a kind (`BATH`, `KITCHEN`, …); an unknown name is of none. */
export const is = (kind: RegExp, name: string): boolean => known(name) && kind.test(name);
/** Outdoor spaces: never in a flat's m² or rooms; printed outside the rooms they stay at their printed spot. */
export const OUTDOOR = /^(balkon|loggia|terrasse|sitzplatz)$/i;
export const BATH = /wc|du|bad|dusche/i;
export const KITCHEN = /küche|kochen/i;
/** Living area: Wohnen, Essen, Wohnen / Essen, Wohnzimmer, Wohnküche – together one room. */
export const LIVING = /essen|wohnen|wohnzimmer|wohnküche/i;
export const HALL = /gang|korridor|entr|diele|flur|vorplatz/i;
/** A room that counts as one Zimmer. */
export const BEDROOM = /^((schlaf|kinder)?zimmer|schlafen)$/i;

/** The flat of a room number: `"21.5"` → `"21"`; `null` without a number. */
export const flatOf = (s: { num: string | null }): string | null => (s.num ? s.num.split(".")[0] : null);
