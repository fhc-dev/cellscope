import type { HandoverConfig, TelemetryEvent } from './rfEngine'

export type RrcDirection = 'UE -> gNB' | 'gNB -> UE' | 'UE-L1 -> RRC'

export type RrcChannel = 'UL-DCCH' | 'DL-DCCH' | 'UL-CCCH' | 'INTERNAL'

export type RrcSeverity = 'normal' | 'handover' | 'pingpong' | 'rlf'

export type RrcProcedureKind = 'handover' | 'rlf' | 'reestablishment'

export type RrcMessageType =
  | 'MeasurementReport'
  | 'RRCReconfiguration'
  | 'RRCReconfigurationComplete'
  | 'RadioLinkFailure_Indication'
  | 'RRCReestablishmentRequest'
  | 'RRCReestablishment'
  | 'RRCReestablishmentComplete'

export type RrcFieldValue =
  | string
  | number
  | boolean
  | null
  | { [key: string]: RrcFieldValue }
  | RrcFieldValue[]

export interface RrcMessage {
  id: string
  timeS: number
  direction: RrcDirection
  channel: RrcChannel
  messageType: RrcMessageType
  servingPci: number | null
  targetPci?: number | null
  severity: RrcSeverity
  procedureId: string
  procedureKind: RrcProcedureKind
  procedureStep: number
  summary: string
  decodedFields: Record<string, RrcFieldValue>
}

function round1(val: number): number {
  return Math.round(val * 10) / 10
}

function round3(val: number): number {
  return Math.round(val * 1000) / 1000
}

function formatCRnti(seqIndex: number): string {
  const num = (0x4a10 + seqIndex * 0x0017) & 0xffff
  return `0x${num.toString(16).toUpperCase().padStart(4, '0')}`
}

/**
 * Generates authentic 3GPP TS 38.331 Layer-3 RRC signaling sequences from a single
 * simulation TelemetryEvent (HANDOVER, PING_PONG, RLF_CALL_DROP, or RECOVERY).
 */
export function buildRrcSequenceForEvent(
  event: TelemetryEvent,
  config: HandoverConfig,
  sequenceIndex: number,
): RrcMessage[] {
  const baseTimeS = event.timeMs / 1000
  const txId = sequenceIndex % 4
  const procId = `proc-${sequenceIndex}-${event.id}`

  if (event.type === 'HANDOVER' || event.type === 'PING_PONG') {
    const isPingPong = event.type === 'PING_PONG'
    const severity: RrcSeverity = isPingPong ? 'pingpong' : 'handover'
    const sourcePci = event.fromPci
    const targetPci = event.toPci
    // In TelemetryEvent for HO/PP, neighborRsrpDbm stores pre-HO serving RSRP and servingRsrpDbm stores target RSRP
    const sourceRsrpDbm =
      event.neighborRsrpDbm !== null
        ? round1(event.neighborRsrpDbm)
        : round1(event.servingRsrpDbm)
    const targetRsrpDbm = round1(event.servingRsrpDbm)
    const newCRnti = formatCRnti(sequenceIndex + 1)

    const msg1: RrcMessage = {
      id: `${procId}-1`,
      timeS: round3(baseTimeS),
      direction: 'UE -> gNB',
      channel: 'UL-DCCH',
      messageType: 'MeasurementReport',
      servingPci: sourcePci,
      targetPci,
      severity,
      procedureId: procId,
      procedureKind: 'handover',
      procedureStep: 1,
      summary: `Event A3 report: PCI-${sourcePci ?? '?'} (${sourceRsrpDbm} dBm) → PCI-${targetPci ?? '?'} (${targetRsrpDbm} dBm)`,
      decodedFields: {
        measId: 1,
        eventId: 'eventA3',
        servingCell: {
          physCellId: sourcePci,
          rsrpDbm: sourceRsrpDbm,
          sinrDb: round1(event.sinrDb),
        },
        neighCell: {
          physCellId: targetPci,
          rsrpDbm: targetRsrpDbm,
        },
        a3Parameters: {
          a3OffsetDb: config.a3OffsetDb,
          hysteresisDb: config.hysteresisDb,
          timeToTriggerMs: config.tttMs,
        },
      },
    }

    const msg2: RrcMessage = {
      id: `${procId}-2`,
      timeS: round3(baseTimeS + 0.04),
      direction: 'gNB -> UE',
      channel: 'DL-DCCH',
      messageType: 'RRCReconfiguration',
      servingPci: sourcePci,
      targetPci,
      severity,
      procedureId: procId,
      procedureKind: 'handover',
      procedureStep: 2,
      summary: `HO command to PCI-${targetPci ?? '?'} (C-RNTI ${newCRnti}, T304=1000ms)`,
      decodedFields: {
        rrcTransactionIdentifier: txId,
        reconfigurationWithSync: {
          spCellConfigCommon: {
            physCellId: targetPci,
          },
          t304: 'ms1000',
          'newUE-Identity': newCRnti,
        },
      },
    }

    const msg3: RrcMessage = {
      id: `${procId}-3`,
      timeS: round3(baseTimeS + 0.08),
      direction: 'UE -> gNB',
      channel: 'UL-DCCH',
      messageType: 'RRCReconfigurationComplete',
      servingPci: targetPci,
      targetPci,
      severity,
      procedureId: procId,
      procedureKind: 'handover',
      procedureStep: 3,
      summary: isPingPong
        ? `HO complete on PCI-${targetPci ?? '?'} [PING-PONG DETECTED]`
        : `HO complete on PCI-${targetPci ?? '?'} [NOMINAL]`,
      decodedFields: {
        rrcTransactionIdentifier: txId,
        targetPhysCellId: targetPci,
        handoverOutcome: isPingPong ? 'pingPongDetected' : 'nominal',
      },
    }

    return [msg1, msg2, msg3]
  }

  if (event.type === 'RLF_CALL_DROP') {
    const rlfMsg: RrcMessage = {
      id: `${procId}-1`,
      timeS: round3(baseTimeS),
      direction: 'UE-L1 -> RRC',
      channel: 'INTERNAL',
      messageType: 'RadioLinkFailure_Indication',
      servingPci: event.fromPci,
      targetPci: null,
      severity: 'rlf',
      procedureId: procId,
      procedureKind: 'rlf',
      procedureStep: 1,
      summary: `T310 expired on PCI-${event.fromPci ?? '?'} (${round1(event.servingRsrpDbm)} dBm < ${config.rlfThresholdDbm} dBm)`,
      decodedFields: {
        cause: 't310-Expiry',
        lastServingPci: event.fromPci,
        servingRsrpDbm: round1(event.servingRsrpDbm),
        rlfThresholdDbm: config.rlfThresholdDbm,
        t310Ms: config.t310Ms,
      },
    }
    return [rlfMsg]
  }

  // RECOVERY -> 3-step RRCReestablishment sequence
  const prevPci = event.fromPci
  const targetPci = event.toPci
  const prevCRnti = formatCRnti(sequenceIndex)

  const reestReq: RrcMessage = {
    id: `${procId}-1`,
    timeS: round3(baseTimeS),
    direction: 'UE -> gNB',
    channel: 'UL-CCCH',
    messageType: 'RRCReestablishmentRequest',
    servingPci: prevPci,
    targetPci,
    severity: 'rlf',
    procedureId: procId,
    procedureKind: 'reestablishment',
    procedureStep: 1,
    summary: `Re-establishment request from PCI-${prevPci ?? '?'} to PCI-${targetPci ?? '?'}`,
    decodedFields: {
      'ue-Identity': {
        'c-RNTI': prevCRnti,
        physCellId: prevPci,
      },
      reestablishmentCause: 'otherFailure',
    },
  }

  const reestSetup: RrcMessage = {
    id: `${procId}-2`,
    timeS: round3(baseTimeS + 0.04),
    direction: 'gNB -> UE',
    channel: 'DL-DCCH',
    messageType: 'RRCReestablishment',
    servingPci: prevPci,
    targetPci,
    severity: 'normal',
    procedureId: procId,
    procedureKind: 'reestablishment',
    procedureStep: 2,
    summary: `RRC Re-establishment granted on PCI-${targetPci ?? '?'} (NCC=0)`,
    decodedFields: {
      rrcTransactionIdentifier: txId,
      nextHopChainingCount: 0,
      targetPhysCellId: targetPci,
    },
  }

  const reestComplete: RrcMessage = {
    id: `${procId}-3`,
    timeS: round3(baseTimeS + 0.08),
    direction: 'UE -> gNB',
    channel: 'UL-DCCH',
    messageType: 'RRCReestablishmentComplete',
    servingPci: targetPci,
    targetPci,
    severity: 'normal',
    procedureId: procId,
    procedureKind: 'reestablishment',
    procedureStep: 3,
    summary: `RRC link restored on PCI-${targetPci ?? '?'} (${round1(event.servingRsrpDbm)} dBm)`,
    decodedFields: {
      rrcTransactionIdentifier: txId,
      selectedPhysCellId: targetPci,
      restoredRsrpDbm: round1(event.servingRsrpDbm),
    },
  }

  return [reestReq, reestSetup, reestComplete]
}

/**
 * Generates the complete chronological 3GPP TS 38.331 L3 RRC trace for a drive-test event list.
 */
export function generateRrcTraceFromEvents(
  events: readonly TelemetryEvent[],
  config: HandoverConfig,
): RrcMessage[] {
  const messages: RrcMessage[] = []
  for (let i = 0; i < events.length; i++) {
    const seq = buildRrcSequenceForEvent(events[i], config, i)
    messages.push(...seq)
  }
  return messages
}

/**
 * Exports captured L3 RRC signaling messages as pretty-printed JSON.
 */
export function exportRrcTraceJson(messages: readonly RrcMessage[]): string {
  return JSON.stringify(
    {
      schema: 'cellscope-3gpp-ts38331-rrc-v1',
      messageCount: messages.length,
      messages,
    },
    null,
    2,
  )
}

export function triggerJsonDownload(jsonContent: string, filename: string): void {
  const blob = new Blob([jsonContent], {
    type: 'application/json;charset=utf-8;',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
