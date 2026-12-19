export type ElementKey = "NO3" | "NH4" | "P" | "K" | "Ca" | "Mg" | "S" | "Cl" | "Fe" | "Zn" | "B" | "Mn" | "Cu" | "Mo";
export type FertilizerElementKey = "N" | ElementKey;
export type SolutionElements = Record<ElementKey, number>;

export type FertilizerInput = {
  id: number;
  name: string;
  cost: number;
  elements: Partial<Record<FertilizerElementKey, number>>;
};

export type SolutionRatio = {
  nh4Percent: number;
  nk: number;
  kca: number;
  kmg: number;
  camg: number;
};

export type SolutionEc = {
  cations: number;
  anions: number;
  deltaCa: number;
  ec: number;
};

export type SolveResult = {
  doses: number[];
  mixedElements: SolutionElements;
  residual: number;
  totalCostPerLiter: number;
  targetRatio: SolutionRatio;
  mixRatio: SolutionRatio;
  targetEc: SolutionEc;
  mixEc: SolutionEc;
};

export const elementOrder: ElementKey[] = ["NO3", "NH4", "P", "K", "Ca", "Mg", "S", "Cl", "Fe", "Zn", "B", "Mn", "Cu", "Mo"];

const atomicMassByElement: Record<ElementKey, number> = {
  NO3: 14.0067,
  NH4: 14.0067,
  P: 30.9738,
  K: 39.0983,
  Ca: 40.078,
  Mg: 24.305,
  S: 32.065,
  Cl: 35.453,
  Fe: 55.845,
  Zn: 65.38,
  B: 10.81,
  Mn: 54.938,
  Cu: 63.546,
  Mo: 95.95,
};

export function createEmptySolutionElements(): SolutionElements {
  return Object.fromEntries(elementOrder.map((key) => [key, 0])) as SolutionElements;
}

export function solutionElementsFromRecord(record: Partial<Record<ElementKey, number>>): SolutionElements {
  const result = createEmptySolutionElements();
  for (const key of elementOrder) {
    result[key] = record[key] ?? 0;
  }
  return result;
}

export function computeSolutionRatio(elements: SolutionElements): SolutionRatio {
  const nh4 = elements.NH4;
  const no3 = elements.NO3;
  const n = nh4 + no3;
  const k = elements.K;
  const ca = elements.Ca;
  const mg = elements.Mg;

  return {
    nh4Percent: safeDivide(100 * nh4, n),
    nk: safeDivide(n, k),
    kca: safeDivide(k, ca),
    kmg: safeDivide(k, mg),
    camg: safeDivide(ca, mg),
  };
}

export function computeSolutionEc(elements: SolutionElements): SolutionEc {
  const cations =
    toMillimoles("NH4", elements.NH4) +
    toMillimoles("K", elements.K) +
    2 * toMillimoles("Ca", elements.Ca) +
    2 * toMillimoles("Mg", elements.Mg);

  const anions =
    -toMillimoles("NO3", elements.NO3) -
    2 * toMillimoles("S", elements.S) -
    toMillimoles("P", elements.P) -
    toMillimoles("Cl", elements.Cl);

  const averageMeq = (cations - anions) / 2;

  return {
    cations,
    anions,
    deltaCa: anions + cations,
    ec: averageMeq > 0 ? 0.095 * averageMeq + 0.19 : 0,
  };
}

export function computeElementsFromDoses(fertilizers: FertilizerInput[], doses: number[]): SolutionElements {
  const result = createEmptySolutionElements();

  for (let index = 0; index < fertilizers.length; index += 1) {
    const fertilizer = fertilizers[index];
    const dose = doses[index] ?? 0;
    if (dose <= 0) {
      continue;
    }

    const explicitNo3 = fertilizer.elements.NO3 ?? 0;
    const explicitNh4 = fertilizer.elements.NH4 ?? 0;
    if (explicitNo3 > 0 || explicitNh4 > 0) {
      result.NO3 += fertilizerPercentageToPpm(explicitNo3) * dose;
      result.NH4 += fertilizerPercentageToPpm(explicitNh4) * dose;
    } else {
      const nitrogenTotal = fertilizer.elements.N ?? 0;
      const nitrogenSplit = inferNitrogenSplit(fertilizer.name);
      result.NO3 += fertilizerPercentageToPpm(nitrogenTotal) * dose * nitrogenSplit.no3;
      result.NH4 += fertilizerPercentageToPpm(nitrogenTotal) * dose * nitrogenSplit.nh4;
    }
    for (const key of elementOrder) {
      if (key === "NO3" || key === "NH4") {
        continue;
      }
      result[key] += fertilizerPercentageToPpm(fertilizer.elements[key] ?? 0) * dose;
    }
  }

  return result;
}

export function solveRecipe(targetElements: SolutionElements, fertilizers: FertilizerInput[]): SolveResult {
  if (fertilizers.length === 0) {
    return buildSolveResult(targetElements, fertilizers, []);
  }

  const activeElements = elementOrder.filter((key) => targetElements[key] > 0 || fertilizers.some((fertilizer) => fertilizerContribution(fertilizer, key) > 0));
  if (activeElements.length === 0) {
    return buildSolveResult(targetElements, fertilizers, new Array<number>(fertilizers.length).fill(0));
  }

  const weightedMatrix = activeElements.map((key) => {
    const sqrtWeight = Math.sqrt(1 / Math.max(targetElements[key], 1));
    return fertilizers.map((fertilizer) => fertilizerContribution(fertilizer, key) * sqrtWeight);
  });
  const weightedTarget = activeElements.map((key) => {
    const sqrtWeight = Math.sqrt(1 / Math.max(targetElements[key], 1));
    return targetElements[key] * sqrtWeight;
  });

  const doses = solveNnls(weightedMatrix, weightedTarget);
  return buildSolveResult(targetElements, fertilizers, doses);
}

function buildSolveResult(targetElements: SolutionElements, fertilizers: FertilizerInput[], doses: number[]): SolveResult {
  const paddedDoses = fertilizers.map((_, index) => clampNonNegative(doses[index] ?? 0));
  const mixedElements = computeElementsFromDoses(fertilizers, paddedDoses);
  const residual = Math.sqrt(
    elementOrder.reduce((sum, key) => {
      const delta = mixedElements[key] - targetElements[key];
      return sum + delta * delta;
    }, 0),
  );
  const totalCostPerLiter = fertilizers.reduce((sum, fertilizer, index) => sum + clampNonNegative(paddedDoses[index]) * fertilizer.cost, 0);

  return {
    doses: paddedDoses,
    mixedElements,
    residual,
    totalCostPerLiter,
    targetRatio: computeSolutionRatio(targetElements),
    mixRatio: computeSolutionRatio(mixedElements),
    targetEc: computeSolutionEc(targetElements),
    mixEc: computeSolutionEc(mixedElements),
  };
}

function fertilizerContribution(fertilizer: FertilizerInput, key: ElementKey): number {
  switch (key) {
    case "NO3":
      if ((fertilizer.elements.NO3 ?? 0) > 0 || (fertilizer.elements.NH4 ?? 0) > 0) {
        return fertilizerPercentageToPpm(fertilizer.elements.NO3 ?? 0);
      }
      return fertilizerPercentageToPpm(fertilizer.elements.N ?? 0) * inferNitrogenSplit(fertilizer.name).no3;
    case "NH4":
      if ((fertilizer.elements.NO3 ?? 0) > 0 || (fertilizer.elements.NH4 ?? 0) > 0) {
        return fertilizerPercentageToPpm(fertilizer.elements.NH4 ?? 0);
      }
      return fertilizerPercentageToPpm(fertilizer.elements.N ?? 0) * inferNitrogenSplit(fertilizer.name).nh4;
    case "P":
    case "K":
    case "Ca":
    case "Mg":
    case "S":
    case "Cl":
    case "Fe":
    case "Zn":
    case "B":
    case "Mn":
    case "Cu":
    case "Mo":
      return fertilizerPercentageToPpm(fertilizer.elements[key] ?? 0);
  }
}

function fertilizerPercentageToPpm(percentage: number): number {
  return percentage * 10;
}

function inferNitrogenSplit(name: string): { no3: number; nh4: number } {
  const normalized = name.toLowerCase();
  if (
    (normalized.includes("calcium") && normalized.includes("ammonium") && normalized.includes("nitrate")) ||
    (normalized.includes("calcium nitrate") && normalized.includes("double salt"))
  ) {
    return { no3: 11 / 12, nh4: 1 / 12 };
  }
  if (normalized.includes("ammonium") && normalized.includes("nitrate")) {
    return { no3: 0.5, nh4: 0.5 };
  }
  if (normalized.includes("ammonium")) {
    return { no3: 0, nh4: 1 };
  }
  if (normalized.includes("urea")) {
    return { no3: 0, nh4: 1 };
  }
  if (normalized.includes("masterblend")) {
    return { no3: 0.875, nh4: 0.125 };
  }
  if (normalized.includes("nitrate")) {
    return { no3: 1, nh4: 0 };
  }
  return { no3: 0.88, nh4: 0.12 };
}

function toMillimoles(key: ElementKey, ppm: number): number {
  return ppm / atomicMassByElement[key];
}

function safeDivide(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function clampNonNegative(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

function solveNnls(matrix: number[][], rhs: number[]): number[] {
  const rows = matrix.length;
  if (rows === 0) {
    return [];
  }
  const cols = matrix[0].length;
  if (cols === 0) {
    return [];
  }

  const x = new Array<number>(cols).fill(0);
  const inPassive = new Array<boolean>(cols).fill(false);

  let maxColNorm = 0;
  for (let col = 0; col < cols; col += 1) {
    let normSq = 0;
    for (let row = 0; row < rows; row += 1) {
      normSq += matrix[row][col] * matrix[row][col];
    }
    maxColNorm = Math.max(maxColNorm, Math.sqrt(normSq));
  }
  let rhsNormSq = 0;
  for (let row = 0; row < rows; row += 1) {
    rhsNormSq += rhs[row] * rhs[row];
  }
  const rhsNorm = Math.sqrt(rhsNormSq);
  if (maxColNorm === 0 || rhsNorm === 0) {
    return x;
  }

  // Lawson-Hanson active-set NNLS.
  const gradTol = 1e-11 * maxColNorm * rhsNorm;
  const maxOuterIterations = Math.max(30, cols * 5);
  const maxInnerIterations = Math.max(30, cols * 5);

  for (let outer = 0; outer < maxOuterIterations; outer += 1) {
    const residual = new Array<number>(rows);
    for (let row = 0; row < rows; row += 1) {
      let ax = 0;
      for (let col = 0; col < cols; col += 1) {
        if (x[col] !== 0) {
          ax += matrix[row][col] * x[col];
        }
      }
      residual[row] = rhs[row] - ax;
    }

    const w = new Array<number>(cols).fill(-Infinity);
    for (let col = 0; col < cols; col += 1) {
      if (inPassive[col]) {
        continue;
      }
      let grad = 0;
      for (let row = 0; row < rows; row += 1) {
        grad += matrix[row][col] * residual[row];
      }
      w[col] = grad;
    }

    const rejected = new Array<boolean>(cols).fill(false);
    let entered = -1;
    let candidateS: number[] | null = null;
    let passiveIndices: number[] = [];

    while (true) {
      let bestCol = -1;
      let bestW = gradTol;
      for (let col = 0; col < cols; col += 1) {
        if (!inPassive[col] && !rejected[col] && w[col] > bestW) {
          bestW = w[col];
          bestCol = col;
        }
      }
      if (bestCol === -1) {
        return x.map(clampNonNegative);
      }

      inPassive[bestCol] = true;
      passiveIndices = [];
      for (let col = 0; col < cols; col += 1) {
        if (inPassive[col]) {
          passiveIndices.push(col);
        }
      }

      const s = solveLeastSquaresPassive(matrix, rhs, passiveIndices);
      if (s[bestCol] > 0) {
        entered = bestCol;
        candidateS = s;
        break;
      }

      inPassive[bestCol] = false;
      rejected[bestCol] = true;
    }

    if (entered === -1 || candidateS === null) {
      return x.map(clampNonNegative);
    }

    let s = candidateS;
    for (let inner = 0; inner < maxInnerIterations; inner += 1) {
      let allPositive = true;
      for (const idx of passiveIndices) {
        if (s[idx] <= 0) {
          allPositive = false;
          break;
        }
      }
      if (allPositive) {
        for (let col = 0; col < cols; col += 1) {
          x[col] = inPassive[col] ? s[col] : 0;
        }
        break;
      }

      let alpha = Infinity;
      let limitingIndex = -1;
      let maxScale = 0;
      for (const idx of passiveIndices) {
        maxScale = Math.max(maxScale, Math.abs(x[idx]), Math.abs(s[idx]));
        if (s[idx] <= 0) {
          const denom = x[idx] - s[idx];
          if (denom > 0) {
            const ratio = x[idx] / denom;
            if (ratio < alpha) {
              alpha = ratio;
              limitingIndex = idx;
            }
          }
        }
      }
      if (!Number.isFinite(alpha) || limitingIndex === -1) {
        break;
      }

      const zeroTol = 1e-13 * maxScale;
      for (const idx of passiveIndices) {
        x[idx] += alpha * (s[idx] - x[idx]);
        if (idx === limitingIndex || x[idx] <= zeroTol) {
          x[idx] = 0;
          inPassive[idx] = false;
        }
      }

      passiveIndices = [];
      for (let col = 0; col < cols; col += 1) {
        if (inPassive[col]) {
          passiveIndices.push(col);
        }
      }
      if (passiveIndices.length === 0) {
        break;
      }
      s = solveLeastSquaresPassive(matrix, rhs, passiveIndices);
    }
  }

  return x.map(clampNonNegative);
}

function solveLeastSquaresPassive(matrix: number[][], rhs: number[], passiveIndices: number[]): number[] {
  const rows = matrix.length;
  const cols = matrix[0].length;
  const k = passiveIndices.length;
  const result = new Array<number>(cols).fill(0);
  if (k === 0) {
    return result;
  }

  const work = Array.from({ length: rows }, (_, row) => passiveIndices.map((col) => matrix[row][col]));
  const qtb = rhs.slice();
  const perm = passiveIndices.slice();
  const limit = Math.min(rows, k);

  let maxDiag = 0;
  let rank = 0;

  for (let step = 0; step < limit; step += 1) {
    let pivotCol = step;
    let pivotNormSq = 0;
    for (let col = step; col < k; col += 1) {
      let normSq = 0;
      for (let row = step; row < rows; row += 1) {
        normSq += work[row][col] * work[row][col];
      }
      if (normSq > pivotNormSq) {
        pivotNormSq = normSq;
        pivotCol = col;
      }
    }

    const pivotNorm = Math.sqrt(pivotNormSq);
    if (step === 0) {
      maxDiag = pivotNorm;
    }
    if (pivotNorm === 0 || pivotNorm <= 1e-12 * maxDiag) {
      break;
    }

    if (pivotCol !== step) {
      for (let row = 0; row < rows; row += 1) {
        const tmp = work[row][step];
        work[row][step] = work[row][pivotCol];
        work[row][pivotCol] = tmp;
      }
      const tmpPerm = perm[step];
      perm[step] = perm[pivotCol];
      perm[pivotCol] = tmpPerm;
    }

    const diag = work[step][step];
    const alpha = diag >= 0 ? -pivotNorm : pivotNorm;
    const u = new Array<number>(rows - step);
    u[0] = diag - alpha;
    let uNormSq = u[0] * u[0];
    for (let row = step + 1; row < rows; row += 1) {
      u[row - step] = work[row][step];
      uNormSq += u[row - step] * u[row - step];
    }

    if (uNormSq > 0) {
      const scale = 2 / uNormSq;
      work[step][step] = alpha;
      for (let row = step + 1; row < rows; row += 1) {
        work[row][step] = 0;
      }

      for (let col = step + 1; col < k; col += 1) {
        let dot = 0;
        for (let row = step; row < rows; row += 1) {
          dot += u[row - step] * work[row][col];
        }
        const factor = scale * dot;
        for (let row = step; row < rows; row += 1) {
          work[row][col] -= factor * u[row - step];
        }
      }

      let dotRhs = 0;
      for (let row = step; row < rows; row += 1) {
        dotRhs += u[row - step] * qtb[row];
      }
      const factorRhs = scale * dotRhs;
      for (let row = step; row < rows; row += 1) {
        qtb[row] -= factorRhs * u[row - step];
      }
    }
    rank = step + 1;
  }

  const y = new Array<number>(k).fill(0);
  for (let row = rank - 1; row >= 0; row -= 1) {
    let sum = 0;
    for (let col = row + 1; col < rank; col += 1) {
      sum += work[row][col] * y[col];
    }
    y[row] = (qtb[row] - sum) / work[row][row];
  }

  for (let idx = 0; idx < rank; idx += 1) {
    result[perm[idx]] = y[idx];
  }
  return result;
}