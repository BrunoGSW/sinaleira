/** Movimento do veículo ao sair do cruzamento. Só `through` alimenta o modelo. */
export type Turn = 'through' | 'left' | 'right'

/**
 * O que um celular conta ao servidor sobre um cruzamento.
 * Nunca contém trajeto, só o evento já resumido no aparelho.
 */
export interface Observation {
  /** `pass`: cruzou sem parar (sinal aberto). `stop`: parou e depois arrancou (sinal abriu). */
  kind: 'pass' | 'stop'
  /** Segundos desde 1970. `pass`: instante na linha de retenção. `stop`: abertura estimada. */
  t: number
  /** Incerteza de `t`, em segundos (1 desvio-padrão). */
  sigma: number
  /** Só em `stop`: quando o veículo parou. */
  stoppedFrom?: number
  turn: Turn
}

export interface SignalPoint {
  id: string
  lat: number
  lon: number
  /** Ponto exato da malha: só vale para a via que passa por ele, não para o viaduto ao lado. */
  exact?: boolean
}

export interface Fix {
  /** Segundos desde 1970. */
  t: number
  lat: number
  lon: number
  /** m/s */
  speed: number
  /** Graus, 0 = norte. `null` quando o GPS não sabe. */
  heading: number | null
  /** Metros. */
  accuracy: number
}

export interface DetectedObservation extends Observation {
  signalId: string
  /** Setor de aproximação, 0 a 7 (45° cada, 0 = indo para o norte). */
  sector: number
}

/** Quantis 10/50/90 de um instante dentro do ciclo, em segundos. */
export interface Quantiles {
  p10: number
  p50: number
  p90: number
}

export interface Backtest {
  /** Observações previstas sem terem sido usadas no ajuste. */
  n: number
  hits: number
  /** Limite inferior de 95% da taxa de acerto (Wilson). */
  lower: number
}

export interface PlanModel {
  /** Ciclo em segundos. */
  cycle: number
  /** Massa posterior desse ciclo contra todos os outros candidatos. */
  cycleMass: number
  /** Probabilidade de o sinal permitir passagem em cada segundo do ciclo. */
  pGreen: number[]
  /** Abertura, em segundos dentro do ciclo. */
  open: Quantiles
  /** Fim da passagem (inclui amarelo). Pode passar de `cycle`. */
  close: Quantiles
  n: number
  days: number
  lastSeen: number
  backtest: Backtest
}

export type EvidenceLevel = 'none' | 'learning' | 'rejected' | 'predicted'

export interface Assessment {
  level: EvidenceLevel
  confidence: 'high' | 'medium' | null
  /** Motivos de não publicar, em ordem de verificação. */
  reasons: string[]
  /** Só existe quando `level` é `predicted`. */
  model: PlanModel | null
  n: number
  days: number
}
