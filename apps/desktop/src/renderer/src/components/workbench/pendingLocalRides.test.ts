import { describe, expect, it } from 'vitest'
import type { FitUploadState, HistoryRecord, HistorySummary } from '../../../../shared/contracts'
import { buildPendingLocalRides, resolveLocalRideTitle } from './pendingLocalRides'

function makeSummary(overrides: Partial<HistorySummary> = {}): HistorySummary {
  return {
    activityId: '11111111-1111-4111-8111-111111111111',
    recordKind: 'complete',
    workout: {
      id: 'wk-tempo-34',
      revision: 1,
      contentHash: 'sha256:abc',
      name: '渐进节奏巡航 - 34分钟'
    },
    startedAt: '2026-12-22T01:00:00.000Z',
    endedAt: '2026-12-22T01:34:00.000Z',
    endReason: 'completed',
    controlSafe: true,
    ...overrides
  }
}

function makePendingUpload(activityId: string, status: 'not_uploaded' | 'uploading' | 'failed' = 'not_uploaded'): FitUploadState {
  if (status === 'failed') {
    return {
      activityId,
      status: 'failed',
      targetOrigin: 'https://example.invalid',
      code: 'UPLOAD_FAILED',
      message: '网络超时',
      retryable: true,
      requestId: null,
      fileSha256Prefix: 'abcdef12',
      updatedAt: '2026-12-22T01:35:00.000Z'
    }
  }
  if (status === 'uploading') {
    return {
      activityId,
      status: 'uploading',
      targetOrigin: 'https://example.invalid',
      startedAt: '2026-12-22T01:35:00.000Z',
      fileSha256Prefix: 'abcdef12'
    }
  }
  return {
    activityId,
    status: 'not_uploaded',
    targetOrigin: 'https://example.invalid',
    canUpload: true,
    blockedReason: null
  }
}

describe('buildPendingLocalRides (P1-5)', () => {
  it('excludes records without a local FIT file and extracts real duration, distance, avgPower, and load', () => {
    const workoutSummary = makeSummary({ activityId: '11111111-1111-4111-8111-111111111111' })
    const workoutDetail: HistoryRecord = {
      ...workoutSummary,
      ownerScope: 'user:test',
      savedAt: '2026-12-22T01:34:05.000Z',
      createdAt: '2026-12-22T01:00:00.000Z',
      setup: { baselineFtpWatts: 200, intensityPercent: 100, globalControlMode: 'erg' },
      endState: 'ended',
      recordKind: 'complete',
      result: {
        schemaVersion: 1,
        activityId: workoutSummary.activityId,
        timing: { effectiveDurationSeconds: 1800 },
        initialSetup: { baselineFtpWatts: 200, intensityPercent: 100, globalControlMode: 'erg' },
        telemetry: {
          power: { average: 180, normalized: 185 },
          cadence: { average: 88 },
          heart_rate: { average: 152 }
        },
        totalDistanceMeters: 16_420
      }
    }

    const segmentSummary = makeSummary({
      activityId: '22222222-2222-4222-8222-222222222222',
      segment: {
        id: 'jietaisi-climb',
        name: '戒台寺 · 古刹山门延伸',
        revision: 1,
        contentHash: 'sha256:seg',
        distanceMeters: 7850,
        totalAscentMeters: 310,
        avgGradePercent: 4.1,
        climbCategory: 'CAT_3'
      }
    })
    const segmentDetail: HistoryRecord = {
      ...segmentSummary,
      ownerScope: 'user:test',
      savedAt: '2026-12-22T02:11:00.000Z',
      createdAt: '2026-12-22T02:00:00.000Z',
      setup: { baselineFtpWatts: 220, intensityPercent: 100, globalControlMode: 'sim' },
      endState: 'ended',
      recordKind: 'complete',
      result: {
        schemaVersion: 1,
        activityId: segmentSummary.activityId,
        sessionKind: 'segment_sim',
        timing: { effectiveDurationSeconds: 651 },
        initialSetup: { baselineFtpWatts: 220, intensityPercent: 100, globalControlMode: 'sim' },
        telemetry: { power: { average: 215 } },
        segmentSummary: {
          segmentId: 'jietaisi-climb',
          segmentName: '戒台寺 · 古刹山门延伸',
          phaseReached: 'cooldown',
          completed: true,
          lockedFinish: {
            timer_seconds: 620,
            elapsed_seconds: 625,
            avg_power_watts: 222,
            max_power_watts: 310,
            avg_speed_kmh: 22.4,
            avg_cadence_rpm: 86,
            avg_heart_rate_bpm: 166,
            vam_m_per_h: 980,
            total_ascent_meters: 310,
            clean_effort: true,
            trainer_difficulty_percent: 100,
            min_trainer_difficulty_percent: 100
          },
          sectors: [],
          trainerDifficultyPercent: 100,
          warmupEnabled: true
        }
      }
    }

    const emptyNoFitSummary = makeSummary({
      activityId: '33333333-3333-4333-8333-333333333333',
      recordKind: 'desktop_fallback_incomplete',
      startedAt: '2026-12-22T03:00:00.000Z',
      endedAt: '2026-12-22T03:00:00.000Z'
    })

    const rides = buildPendingLocalRides([
      {
        item: workoutSummary,
        uploadState: makePendingUpload(workoutSummary.activityId, 'not_uploaded'),
        fitStatus: { activityId: workoutSummary.activityId, available: true, sizeBytes: 42_000 },
        detail: workoutDetail
      },
      {
        item: segmentSummary,
        uploadState: makePendingUpload(segmentSummary.activityId, 'failed'),
        fitStatus: { activityId: segmentSummary.activityId, available: true, sizeBytes: 28_000 },
        detail: segmentDetail
      },
      {
        item: emptyNoFitSummary,
        uploadState: makePendingUpload(emptyNoFitSummary.activityId, 'not_uploaded'),
        fitStatus: { activityId: emptyNoFitSummary.activityId, available: false, sizeBytes: null },
        detail: null
      }
    ])

    // Must exclude the no-FIT interrupted record completely
    expect(rides).toHaveLength(2)
    expect(rides.map(r => r.activityId)).toEqual([workoutSummary.activityId, segmentSummary.activityId])

    // Workout ride has real duration, distance, avgPower, loadValue
    expect(rides[0]).toMatchObject({
      title: '渐进节奏巡航 - 34分钟',
      durationSeconds: 1800,
      distanceM: 16420,
      avgPowerW: 180,
      loadValue: 43,
      fitAvailable: true,
      uploadStatus: 'pending'
    })

    // Completed segment ride resolves segment distance, duration, avgPower, loadValue, and failed error message
    expect(rides[1]).toMatchObject({
      title: '戒台寺 · 古刹山门延伸',
      durationSeconds: 651,
      distanceM: 7850,
      avgPowerW: 215,
      loadValue: 17,
      fitAvailable: true,
      uploadStatus: 'failed',
      uploadError: '网络超时'
    })
  })

  it('resolves authoritative segment/workout title for Bridge localRideAction upload & export', () => {
    const workoutSummary = makeSummary({
      activityId: 'aaaa1111-1111-4111-8111-111111111111',
      workout: { id: 'wk-1', revision: 1, contentHash: 'sha256:1', name: '渐进节奏巡航 - 34分钟' }
    })
    const segmentSummary = makeSummary({
      activityId: 'bbbb2222-2222-4222-8222-222222222222',
      segment: {
        id: 'jietaisi-ext',
        name: '戒台寺 · 古刹山门延伸',
        revision: 1,
        contentHash: 'sha256:2',
        distanceMeters: 7850,
        totalAscentMeters: 310,
        avgGradePercent: 4.1,
        climbCategory: 'CAT_3'
      }
    })
    const pendingFallback = [
      {
        activityId: 'cccc3333-3333-4333-8333-333333333333',
        title: '崂山 · 流清河至劈石口大环海',
        endedAt: '2026-12-16T08:00:00.000Z',
        durationSeconds: 1200,
        distanceM: 9000,
        avgPowerW: 200,
        loadValue: 32,
        isWalFallback: false,
        fitAvailable: true,
        uploadStatus: 'pending' as const,
        uploadError: null
      }
    ]

    expect(
      resolveLocalRideTitle(workoutSummary.activityId, [workoutSummary, segmentSummary], pendingFallback)
    ).toBe('渐进节奏巡航 - 34分钟')
    expect(
      resolveLocalRideTitle(segmentSummary.activityId, [workoutSummary, segmentSummary], pendingFallback)
    ).toBe('戒台寺 · 古刹山门延伸')
    expect(
      resolveLocalRideTitle('cccc3333-3333-4333-8333-333333333333', [workoutSummary, segmentSummary], pendingFallback)
    ).toBe('崂山 · 流清河至劈石口大环海')
    expect(
      resolveLocalRideTitle('dddd4444-4444-4444-8444-444444444444', [workoutSummary, segmentSummary], pendingFallback)
    ).toBeUndefined()
  })
})
