import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeElementsFromDoses,
  computeSolutionEc,
  createEmptySolutionElements,
  solveRecipe,
  solutionElementsFromRecord,
  type FertilizerInput,
} from "./calculatorEngine.ts";

/**
 * Reference data from "Nutrient Solutions for Greenhouse Crops" (Nouryon / Eurofins Agro /
 * SQM / Yara), Chapter 13 — Cucumber (Cucumis sativus), Inert Substrate (printed p. 41 / PDF p. 43),
 * matching `Cucumber - Booklet - IS - #0 Standart` (Solution id=156 in `sample_data/nscalc.db`).
 *
 * The booklet's A+B tank recipes are given for 1000 L stock tanks at 100x concentration
 * (100,000 L working solution), so:
 *   - 1 kg in A/B tank = 0.01 g/L
 *   - 1 g  in A/B tank = 0.00001 g/L
 */
const CUCUMBER_STANDARD_TARGET = solutionElementsFromRecord({
  NO3: 224,
  NH4: 18,
  P: 39,
  K: 313,
  Ca: 160,
  Mg: 33,
  S: 44,
  Cl: 0,
  Fe: 0.84,
  Zn: 0.327,
  B: 0.27,
  Mn: 0.55,
  Cu: 0.048,
  Mo: 0.048,
});

// Booklet Table 5 (p. 26) fertilizer nutrient percentages (% elemental w/w).
const BOOKLET_MICRO_FERTILIZERS: FertilizerInput[] = [
  { id: 101, name: "Iron DTPA 6%", cost: 1, elements: { Fe: 6 } },
  { id: 102, name: "Manganese EDTA 13%", cost: 1, elements: { Mn: 13 } },
  { id: 103, name: "Zinc EDTA 15%", cost: 1, elements: { Zn: 15 } },
  { id: 104, name: "Copper EDTA 15%", cost: 1, elements: { Cu: 15 } },
  { id: 105, name: "Borax 11.3% B", cost: 1, elements: { B: 11.3 } },
  { id: 106, name: "Sodium molybdate 39.6%", cost: 1, elements: { Mo: 39.6 } },
];

const BOOKLET_CUCUMBER_FERTILIZERS: FertilizerInput[] = [
  { id: 1, name: "Calcium nitrate double salt", cost: 1, elements: { N: 15.5, Ca: 19 } },
  { id: 2, name: "Potassium nitrate", cost: 1, elements: { NO3: 13.7, K: 38.6 } },
  { id: 3, name: "Monopotassium phosphate", cost: 1, elements: { P: 22.7, K: 28.7 } },
  { id: 4, name: "Magnesium sulphate", cost: 1, elements: { Mg: 9.7, S: 13 } },
  { id: 5, name: "Monoammonium phosphate", cost: 1, elements: { NH4: 12, P: 26.3 } },
  ...BOOKLET_MICRO_FERTILIZERS,
];

// Exact parsed macro fertilizers from `sample_data/nscalc.db` (ids 31, 21, 24, 23, 20).
const DB_MACRO_FERTILIZERS: FertilizerInput[] = [
  {
    id: 31,
    name: "Calcium nitrate - double salt",
    cost: 1,
    elements: { NO3: 14.2291810726624, NH4: 1.29356191569658, Ca: 18.5066402828891 },
  },
  {
    id: 21,
    name: "Potassium nitrate",
    cost: 1,
    elements: { NO3: 13.8261570283053, K: 38.594324428966 },
  },
  {
    id: 24,
    name: "Monopotassium phosphate",
    cost: 1,
    elements: { P: 22.7149842642772, K: 28.6732134759053 },
  },
  {
    id: 23,
    name: "Magnesium sulfate",
    cost: 1,
    elements: { Mg: 9.84136090511048, S: 12.9833563057231 },
  },
  {
    id: 20,
    name: "Monoammonium phosphate",
    cost: 215,
    elements: { NH4: 12.1526634728717, P: 26.8738260797892 },
  },
];

// Published A+B tank weights for 1000 L x 100 (100,000 L working solution):
// Tank A: 86 kg Ca(NO3)2, 18 kg KNO3, 1396 g Fe, 423 g Mn, 218 g Zn, 32 g Cu
// Tank B: 55 kg KNO3 (73 kg total), 11 kg MKP, 34 kg MgSO4, 5 kg MAP, 239 g Borax, 12 g Na2MoO4
const BOOKLET_EXPECTED_DOSES_G_PER_L = {
  calciumNitrate: 86 / 100,
  potassiumNitrate: (18 + 55) / 100,
  mkp: 11 / 100,
  magnesiumSulfate: 34 / 100,
  map: 5 / 100,
  iron: 1396 / 100_000,
  manganese: 423 / 100_000,
  zinc: 218 / 100_000,
  copper: 32 / 100_000,
  borax: 239 / 100_000,
  sodiumMolybdate: 12 / 100_000,
};

function assertNear(actual: number, expected: number, tolerance: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance}, got ${actual}`,
  );
}

describe("Cucumber Standard (Booklet p. 41 / PDF p. 43, Inert Substrate)", () => {
  it("computes balanced cations/anions (~20 meq/L) and EC (~2.1 mS/cm) for the target solution", () => {
    const ec = computeSolutionEc(CUCUMBER_STANDARD_TARGET);

    // Booklet mmol/L: NH4 1.25 + K 8 + 2*Ca 8 + 2*Mg 2.75 = 20.0 meq/L
    assertNear(ec.cations, 20.0, 0.05, "cations (meq/L)");
    // Booklet mmol/L: -(NO3 16 + 2*S 2.75 + P 1.25) = -20.0 meq/L
    assertNear(ec.anions, -20.0, 0.05, "anions (meq/L)");
    assertNear(ec.deltaCa, 0, 0.05, "charge balance deltaCa");
    // Sonneveld formula 0.095 * 20 + 0.19 = 2.09 mS/cm (booklet lists 2.2 mS/cm)
    assertNear(ec.ec, 2.09, 0.02, "EC (mS/cm)");
  });

  it("reproduces the target concentrations from the booklet's published A+B tank doses", () => {
    const doses = [
      BOOKLET_EXPECTED_DOSES_G_PER_L.calciumNitrate,
      BOOKLET_EXPECTED_DOSES_G_PER_L.potassiumNitrate,
      BOOKLET_EXPECTED_DOSES_G_PER_L.mkp,
      BOOKLET_EXPECTED_DOSES_G_PER_L.magnesiumSulfate,
      BOOKLET_EXPECTED_DOSES_G_PER_L.map,
      BOOKLET_EXPECTED_DOSES_G_PER_L.iron,
      BOOKLET_EXPECTED_DOSES_G_PER_L.manganese,
      BOOKLET_EXPECTED_DOSES_G_PER_L.zinc,
      BOOKLET_EXPECTED_DOSES_G_PER_L.copper,
      BOOKLET_EXPECTED_DOSES_G_PER_L.borax,
      BOOKLET_EXPECTED_DOSES_G_PER_L.sodiumMolybdate,
    ];

    const elements = computeElementsFromDoses(BOOKLET_CUCUMBER_FERTILIZERS, doses);

    assertNear(elements.NO3, CUCUMBER_STANDARD_TARGET.NO3, 3.0, "NO3 ppm");
    assertNear(elements.NH4, CUCUMBER_STANDARD_TARGET.NH4, 1.0, "NH4 ppm");
    assertNear(elements.P, CUCUMBER_STANDARD_TARGET.P, 1.0, "P ppm");
    assertNear(elements.K, CUCUMBER_STANDARD_TARGET.K, 2.0, "K ppm");
    assertNear(elements.Ca, CUCUMBER_STANDARD_TARGET.Ca, 4.0, "Ca ppm");
    assertNear(elements.Mg, CUCUMBER_STANDARD_TARGET.Mg, 0.5, "Mg ppm");
    assertNear(elements.S, CUCUMBER_STANDARD_TARGET.S, 0.5, "S ppm");
    assertNear(elements.Fe, CUCUMBER_STANDARD_TARGET.Fe, 0.005, "Fe ppm");
    assertNear(elements.Mn, CUCUMBER_STANDARD_TARGET.Mn, 0.002, "Mn ppm");
    assertNear(elements.Zn, CUCUMBER_STANDARD_TARGET.Zn, 0.002, "Zn ppm");
    assertNear(elements.Cu, CUCUMBER_STANDARD_TARGET.Cu, 0.001, "Cu ppm");
    assertNear(elements.B, CUCUMBER_STANDARD_TARGET.B, 0.002, "B ppm");
    assertNear(elements.Mo, CUCUMBER_STANDARD_TARGET.Mo, 0.001, "Mo ppm");
  });

  it("solves the booklet recipe doses (macros + micros) close to the published A+B tank weights", () => {
    const result = solveRecipe(CUCUMBER_STANDARD_TARGET, BOOKLET_CUCUMBER_FERTILIZERS);

    for (const dose of result.doses) {
      assert.ok(dose >= 0, `dose must be non-negative, got ${dose}`);
    }

    // Macro tank weights in kg per 1000 L at 100x (= dose g/L * 100)
    assertNear(result.doses[0] * 100, 86, 1.5, "Calcium nitrate solid (kg)");
    assertNear(result.doses[1] * 100, 73, 1.5, "Potassium nitrate total A+B (kg)");
    assertNear(result.doses[2] * 100, 11, 1.5, "Monopotassium phosphate (kg)");
    assertNear(result.doses[3] * 100, 34, 0.5, "Magnesium sulphate (kg)");
    assertNear(result.doses[4] * 100, 5, 1.2, "Monoammonium phosphate (kg)");

    // Micro tank weights in g per 1000 L at 100x (= dose g/L * 100,000)
    assertNear(result.doses[5] * 100_000, 1396, 5, "Iron DTPA 6% (g)");
    assertNear(result.doses[6] * 100_000, 423, 1, "Manganese EDTA 13% (g)");
    assertNear(result.doses[7] * 100_000, 218, 1, "Zinc EDTA 15% (g)");
    assertNear(result.doses[8] * 100_000, 32, 0.5, "Copper EDTA 15% (g)");
    assertNear(result.doses[9] * 100_000, 239, 1, "Borax 11.3% B (g)");
    assertNear(result.doses[10] * 100_000, 12, 0.5, "Sodium molybdate 39.6% (g)");

    // Solved micronutrients should match targets essentially exactly
    assertNear(result.mixedElements.Fe, CUCUMBER_STANDARD_TARGET.Fe, 1e-4, "mixed Fe");
    assertNear(result.mixedElements.Mn, CUCUMBER_STANDARD_TARGET.Mn, 1e-4, "mixed Mn");
    assertNear(result.mixedElements.Zn, CUCUMBER_STANDARD_TARGET.Zn, 1e-4, "mixed Zn");
    assertNear(result.mixedElements.Cu, CUCUMBER_STANDARD_TARGET.Cu, 1e-4, "mixed Cu");
    assertNear(result.mixedElements.B, CUCUMBER_STANDARD_TARGET.B, 1e-4, "mixed B");
    assertNear(result.mixedElements.Mo, CUCUMBER_STANDARD_TARGET.Mo, 1e-4, "mixed Mo");
    assertNear(result.mixEc.ec, result.targetEc.ec, 0.02, "mix EC vs target EC");
  });

  it("solves Cucumber - Booklet - IS - #0 Standart using the sample_data/nscalc.db fertilizers", () => {
    const fertilizers = [...DB_MACRO_FERTILIZERS, ...BOOKLET_MICRO_FERTILIZERS];
    const result = solveRecipe(CUCUMBER_STANDARD_TARGET, fertilizers);

    // With the exact 99.8%-purity DB formula weights, solved doses match booklet kg even more tightly
    assertNear(result.doses[0] * 100, 86, 0.6, "DB Calcium nitrate - double salt (kg)");
    assertNear(result.doses[1] * 100, 73, 0.6, "DB Potassium nitrate (kg)");
    assertNear(result.doses[2] * 100, 11, 0.6, "DB Monopotassium phosphate (kg)");
    assertNear(result.doses[3] * 100, 34, 0.5, "DB Magnesium sulfate (kg)");
    assertNear(result.doses[4] * 100, 5, 0.8, "DB Monoammonium phosphate (kg)");

    assertNear(result.mixedElements.NO3, 224, 0.5, "mixed NO3");
    assertNear(result.mixedElements.NH4, 18, 0.2, "mixed NH4");
    assertNear(result.mixedElements.P, 39, 0.2, "mixed P");
    assertNear(result.mixedElements.K, 313, 0.5, "mixed K");
    assertNear(result.mixedElements.Ca, 160, 0.5, "mixed Ca");
    assertNear(result.mixedElements.Mg, 33, 0.3, "mixed Mg");
    assertNear(result.mixedElements.S, 44, 0.3, "mixed S");
    assertNear(result.mixEc.deltaCa, 0, 0.01, "mix ion balance deltaCa");
  });

  it("keeps doses non-negative via NNLS when unneeded candidate fertilizers are included", () => {
    const extraFertilizers: FertilizerInput[] = [
      ...DB_MACRO_FERTILIZERS,
      // Target Cl is 0, so calcium chloride should receive a zero dose.
      { id: 201, name: "Calcium chloride", cost: 1, elements: { Ca: 36, Cl: 63.9 } },
      // Extra potassium sulfate is redundant here; solver must still stay non-negative and accurate.
      { id: 202, name: "Potassium sulfate", cost: 1, elements: { K: 44.8, S: 18.3 } },
    ];

    const result = solveRecipe(CUCUMBER_STANDARD_TARGET, extraFertilizers);

    for (const dose of result.doses) {
      assert.ok(dose >= 0, `dose must be non-negative, got ${dose}`);
    }
    assertNear(result.doses[5], 0, 1e-6, "Calcium chloride dose when target Cl = 0");
    assertNear(result.mixedElements.Ca, CUCUMBER_STANDARD_TARGET.Ca, 1.0, "Ca ppm");
    assertNear(result.mixedElements.K, CUCUMBER_STANDARD_TARGET.K, 1.0, "K ppm");
    assertNear(result.mixedElements.Cl, 0, 1e-3, "Cl ppm");
  });
});
