import { describe, expect, it } from 'vitest'
import { DEFAULT_HANDOVER_CONFIG, type TelemetryEvent } from '../rfEngine'
import {
  exportRrcTraceJson,
  generateRrcTraceFromEvents,
  type RrcFieldValue,
} from '../rrcSignaling'

function asRecord(val: RrcFieldValue): Record<string, RrcFieldValue> {
  return val as Record<string, RrcFieldValue>
}

describe('3GPP TS 38.331 RRC L3 Signaling Generator', () => {
  it('emits 3-step MeasurementReport -> RRCReconfiguration -> RRCReconfigurationComplete with matching txId and accurate PCI/RSRP', () => {
    const hoEvent: TelemetryEvent = {
      id: 'evt-5200-handover-101-102',
      timeMs: 5200,
      type: 'HANDOVER',
      fromPci: 101,
      toPci: 102,
      servingRsrpDbm: -96.4,
      neighborRsrpDbm: -124.2,
      sinrDb: 7.5,
      message: 'Event A3 HO PCI-101 -> PCI-102',
    }
    const ppEvent: TelemetryEvent = {
      id: 'evt-6500-ping_pong-102-101',
      timeMs: 6500,
      type: 'PING_PONG',
      fromPci: 102,
      toPci: 101,
      servingRsrpDbm: -91.8,
      neighborRsrpDbm: -97.1,
      sinrDb: 9.2,
      message: 'Ping-Pong HO PCI-102 -> PCI-101',
    }

    const messages = generateRrcTraceFromEvents(
      [hoEvent, ppEvent],
      DEFAULT_HANDOVER_CONFIG,
    )
    expect(messages).toHaveLength(6)

    // Nominal handover sequence (messages 0..2)
    const [m1, m2, m3] = messages.slice(0, 3)
    expect(m1.messageType).toBe('MeasurementReport')
    expect(m1.channel).toBe('UL-DCCH')
    expect(m1.direction).toBe('UE -> gNB')
    expect(m1.timeS).toBeCloseTo(5.2, 3)
    expect(m1.severity).toBe('handover')
    expect(asRecord(m1.decodedFields.servingCell).physCellId).toBe(101)
    expect(asRecord(m1.decodedFields.servingCell).rsrpDbm).toBeCloseTo(-124.2, 1)
    expect(asRecord(m1.decodedFields.neighCell).physCellId).toBe(102)
    expect(asRecord(m1.decodedFields.neighCell).rsrpDbm).toBeCloseTo(-96.4, 1)

    expect(m2.messageType).toBe('RRCReconfiguration')
    expect(m2.channel).toBe('DL-DCCH')
    expect(m2.direction).toBe('gNB -> UE')
    expect(m2.timeS).toBeCloseTo(5.24, 3)
    const syncIe = asRecord(m2.decodedFields.reconfigurationWithSync)
    expect(asRecord(syncIe.spCellConfigCommon).physCellId).toBe(102)
    expect(syncIe.t304).toBe('ms1000')
    expect(typeof syncIe['newUE-Identity']).toBe('string')

    expect(m3.messageType).toBe('RRCReconfigurationComplete')
    expect(m3.channel).toBe('UL-DCCH')
    expect(m3.direction).toBe('UE -> gNB')
    expect(m3.timeS).toBeCloseTo(5.28, 3)
    expect(m3.decodedFields.rrcTransactionIdentifier).toBe(
      m2.decodedFields.rrcTransactionIdentifier,
    )
    expect(m3.decodedFields.targetPhysCellId).toBe(102)
    expect(m3.decodedFields.handoverOutcome).toBe('nominal')

    // Ping-pong handover sequence (messages 3..5)
    const [, ppReconf, ppComplete] = messages.slice(3, 6)
    expect(ppComplete.severity).toBe('pingpong')
    expect(ppComplete.decodedFields.handoverOutcome).toBe('pingPongDetected')
    expect(ppComplete.decodedFields.rrcTransactionIdentifier).toBe(
      ppReconf.decodedFields.rrcTransactionIdentifier,
    )
  })

  it('emits t310-Expiry on RLF followed by 3-step RRCReestablishment sequence on RECOVERY', () => {
    const rlfEvent: TelemetryEvent = {
      id: 'evt-9500-rlf-301',
      timeMs: 9500,
      type: 'RLF_CALL_DROP',
      fromPci: 301,
      toPci: null,
      servingRsrpDbm: -112.4,
      neighborRsrpDbm: -118.1,
      sinrDb: -8.4,
      message: 'RLF Call Drop on PCI-301',
    }
    const recoveryEvent: TelemetryEvent = {
      id: 'evt-12100-rec-302',
      timeMs: 12100,
      type: 'RECOVERY',
      fromPci: 301,
      toPci: 302,
      servingRsrpDbm: -92.5,
      neighborRsrpDbm: -120.0,
      sinrDb: 13.5,
      message: 'RRC Recovery on PCI-302',
    }

    const messages = generateRrcTraceFromEvents(
      [rlfEvent, recoveryEvent],
      DEFAULT_HANDOVER_CONFIG,
    )
    expect(messages).toHaveLength(4)

    const [rlf, req, reest, complete] = messages
    expect(rlf.messageType).toBe('RadioLinkFailure_Indication')
    expect(rlf.channel).toBe('INTERNAL')
    expect(rlf.severity).toBe('rlf')
    expect(rlf.decodedFields.cause).toBe('t310-Expiry')
    expect(rlf.decodedFields.lastServingPci).toBe(301)
    expect(rlf.decodedFields.rlfThresholdDbm).toBe(
      DEFAULT_HANDOVER_CONFIG.rlfThresholdDbm,
    )
    expect(rlf.decodedFields.t310Ms).toBe(DEFAULT_HANDOVER_CONFIG.t310Ms)

    expect(req.messageType).toBe('RRCReestablishmentRequest')
    expect(req.channel).toBe('UL-CCCH')
    expect(req.direction).toBe('UE -> gNB')
    expect(asRecord(req.decodedFields['ue-Identity']).physCellId).toBe(301)
    expect(req.decodedFields.reestablishmentCause).toBe('otherFailure')

    expect(reest.messageType).toBe('RRCReestablishment')
    expect(reest.channel).toBe('DL-DCCH')
    expect(reest.direction).toBe('gNB -> UE')
    expect(reest.decodedFields.nextHopChainingCount).toBe(0)
    expect(reest.decodedFields.targetPhysCellId).toBe(302)

    expect(complete.messageType).toBe('RRCReestablishmentComplete')
    expect(complete.channel).toBe('UL-DCCH')
    expect(complete.direction).toBe('UE -> gNB')
    expect(complete.decodedFields.selectedPhysCellId).toBe(302)
    expect(complete.decodedFields.restoredRsrpDbm).toBeCloseTo(-92.5, 1)
  })

  it('exports valid parseable JSON containing all captured messages', () => {
    const events: TelemetryEvent[] = [
      {
        id: 'evt-1',
        timeMs: 2500,
        type: 'HANDOVER',
        fromPci: 201,
        toPci: 202,
        servingRsrpDbm: -88.0,
        neighborRsrpDbm: -93.5,
        sinrDb: 11.2,
        message: 'HO 201 -> 202',
      },
    ]

    const messages = generateRrcTraceFromEvents(events, DEFAULT_HANDOVER_CONFIG)
    const json = exportRrcTraceJson(messages)
    const parsed = JSON.parse(json) as {
      schema: string
      messageCount: number
      messages: typeof messages
    }

    expect(parsed.schema).toBe('cellscope-3gpp-ts38331-rrc-v1')
    expect(parsed.messageCount).toBe(3)
    expect(parsed.messages).toHaveLength(3)
    expect(parsed.messages[0].messageType).toBe('MeasurementReport')
    expect(parsed.messages[2].messageType).toBe('RRCReconfigurationComplete')
  })
})
