/** Room names of the architect's stamps and what they are, in one place for stamps, flats and the pipeline. */

/** Stamp names the plan reads as rooms. */
export const NAME = /^(Zimmer|Schlafzimmer|Kinderzimmer|Küche|Kochen|Essen|Wohnen|Wohnen \/ Essen|Wohnzimmer|Gang|Korridor|Entrée|Diele|Flur|Wc\/Du|WC|Du\/WC|Bad|Dusche|Reduit|Abstellraum|Balkon|Loggia|Terrasse|Sitzplatz|Büro|Arbeiten)$/i;
/** Outdoor spaces: never in a flat's m² or rooms; printed outside the rooms they stay at their printed spot. */
export const OUTDOOR = /^(balkon|loggia|terrasse|sitzplatz)$/i;
export const BATH = /wc|du|bad|dusche/i;
export const KITCHEN = /küche|kochen/i;
/** Living area: Wohnen, Essen, Wohnen / Essen, Wohnzimmer – together one room. */
export const LIVING = /essen|wohnen|wohnzimmer/i;
export const HALL = /gang|korridor|entr|diele|flur/i;
/** A room that counts as one Zimmer. */
export const BEDROOM = /^(schlaf|kinder)?zimmer$/i;

/** The flat of a room number: `"21.5"` → `"21"`; `null` without a number. */
export const flatOf = (s: { num: string | null }): string | null => (s.num ? s.num.split(".")[0] : null);
