import type { RfFaultEvent, RfFaultType } from './rfDiagnostics'

export interface FaultGuidance {
  /** Jargon-free 1-line summary of what an everyday mobile user experiences. */
  userImpact: string
  /** Concrete 1-line RF engineering optimization action to resolve the fault. */
  recommendedAction: string
}

const FAULT_GUIDANCE_MAP: Record<RfFaultType, FaultGuidance> = {
  COVERAGE_HOLE: {
    userImpact:
      'Calls drop or data stalls because signal strength falls below usable threshold.',
    recommendedAction:
      'Increase serving site TX power, adjust antenna tilt, or add an infill sector.',
  },
  PILOT_POLLUTION: {
    userImpact:
      'Slow 5G speeds and high packet loss from multiple towers interfering with each other.',
    recommendedAction:
      'Down-tilt interfering neighbor sectors to establish one clear dominant PCI.',
  },
  PING_PONG: {
    userImpact:
      'Battery drain and brief audio/data glitches from rapid back-and-forth tower switching.',
    recommendedAction:
      'Increase A3 handover hysteresis (+2 dB) or Time-to-Trigger (TTT) to stop oscillation.',
  },
  TOO_LATE_HO: {
    userImpact:
      'Call drops right at cell edges because the phone switches towers too late.',
    recommendedAction:
      'Lower A3 offset or shorten TTT so handover triggers earlier before RLF.',
  },
}

/**
 * Returns plain-English user impact and actionable RF engineering remediation
 * for any of the four automated RF fault classes.
 */
export function getFaultGuidance(
  fault: Pick<RfFaultEvent, 'type'> | RfFaultType,
): FaultGuidance {
  const faultType: RfFaultType = typeof fault === 'string' ? fault : fault.type
  return FAULT_GUIDANCE_MAP[faultType]
}
