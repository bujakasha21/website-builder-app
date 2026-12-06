/**
 * Interior styles a client can pick before the plan is rendered. The same list feeds the picker (name, line, swatch)
 * and the image prompts (prompt), so 2D, 3D and the angle views are furnished in one style.
 * Chosen from what Swiss/European home-staging and real-estate visualisers offer most: a calm local default,
 * the Nordic/Japanese minimal family, mid-century, loft, warm Mediterranean, Parisian classic, alpine and dark luxury.
 */
export type PlanStyle = { id: string; name: string; line: string; swatch: [string, string, string]; prompt: string };

export const PLAN_STYLES: PlanStyle[] = [
  {
    id: "swiss-modern",
    name: "Swiss modern",
    line: "Light oak, off-white, sage and sand",
    swatch: ["#d9c3a0", "#f3f0ea", "#a7b39a"],
    prompt: "calm modern Swiss style: light natural oak, off-white walls, sage green and sand fabrics, clean-lined low sofa, slim oak and brushed-steel furniture, linen curtains, a few green plants in stone pots",
  },
  {
    id: "scandinavian",
    name: "Scandinavian",
    line: "Pale wood, white, soft greys, wool",
    swatch: ["#e8dcc6", "#ffffff", "#b9bcbf"],
    prompt: "Scandinavian style: white walls, pale ash and birch wood, light grey and oatmeal wool and linen textiles, sheepskin throws, simple rounded furniture on tapered wooden legs, paper and opal-glass pendant lamps, cosy and bright, potted plants",
  },
  {
    id: "japandi",
    name: "Japandi",
    line: "Low wood furniture, linen, calm",
    swatch: ["#b08d6a", "#ece4d8", "#4a4541"],
    prompt: "Japandi style: low-slung furniture, a mix of light oak and dark stained wood, linen and cotton in beige, clay and charcoal, rice-paper lanterns, handmade ceramics, a bonsai or olive tree, very few objects, quiet and balanced",
  },
  {
    id: "mid-century",
    name: "Mid-century",
    line: "Walnut, tapered legs, olive and rust",
    swatch: ["#7a4a2b", "#c98b3a", "#6f7444"],
    prompt: "mid-century modern style: walnut and teak furniture with tapered legs, a moulded lounge chair, olive, mustard and rust accents, brass floor lamps, geometric wool rug, sideboard with records and books",
  },
  {
    id: "industrial",
    name: "Industrial loft",
    line: "Concrete, black steel, cognac leather",
    swatch: ["#8e8e8a", "#2b2b2b", "#9a5b32"],
    prompt: "industrial loft style: polished concrete accents, black steel frames and shelving, a cognac leather sofa, reclaimed wood dining table, metal pendant lamps, dark grey textiles, large plants",
  },
  {
    id: "mediterranean",
    name: "Warm minimal",
    line: "Lime plaster, travertine, rattan, curves",
    swatch: ["#e9dcc7", "#c97c5d", "#b9a57f"],
    prompt: "warm Mediterranean minimal style: lime-plaster texture, travertine and terracotta accents, curved cream boucle sofa, rattan and cane chairs, linen in sand and white, olive trees in clay pots",
  },
  {
    id: "classic",
    name: "Parisian classic",
    line: "Herringbone, velvet, marble, brass",
    swatch: ["#c2a06d", "#5f6f5a", "#ece8e1"],
    prompt: "Parisian classic style: herringbone oak parquet, elegant velvet sofa in muted green or blush, marble side tables, brass details, curved-back dining chairs, a large framed mirror, fresh flowers",
  },
  {
    id: "alpine",
    name: "Alpine modern",
    line: "Larch, loden wool, stone, cosy",
    swatch: ["#a8794d", "#6b6f5e", "#d8d2c6"],
    prompt: "modern alpine chalet style: warm larch and spruce wood, loden and boiled-wool textiles in moss and grey, natural stone accents, chunky knitted throws, leather armchair, cosy warm light",
  },
  {
    id: "luxury",
    name: "Urban luxury",
    line: "Smoked oak, marble, deep green, brass",
    swatch: ["#4b3a2e", "#2f4a3f", "#c9a86a"],
    prompt: "dark urban luxury style: smoked oak, veined marble, deep green and navy velvet, brushed brass fittings, sculptural lighting, large abstract art, plush wool rug",
  },
];

export const DEFAULT_STYLE = PLAN_STYLES[0].id;
export const styleById = (id?: string) => PLAN_STYLES.find((s) => s.id === id) ?? PLAN_STYLES[0];
