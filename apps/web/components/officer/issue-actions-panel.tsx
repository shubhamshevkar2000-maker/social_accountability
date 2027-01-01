'use client';

import * as React from 'react';
import type {
  LocationSource,
  OfficerIssueDetail,
  OfficerRoutingOptionsRes,
} from '@civicpulse/shared';
import {
  ArrowRightLeft,
  Camera,
  CheckCircle2,
  MapPin,
  Play,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  acknowledgeIssue,
  ApiClientError,
  assignOrRerouteIssue,
  fetchRoutingOptions,
  resolveIssue,
  signAfterUpload,
  updateIssueStatus,
  uploadAfterPhotoToSignedUrl,
} from '@/lib/api';
import {
  canAcknowledge,
  canAssignOrReroute,
  canResolve,
  canStartWork,
  isOfficerActionable,
  submitAfterPhotoResolution,
  validateAfterPhotoFile,
  validateResolutionDraft,
  type ResolutionUploadStep,
} from '@/lib/officer-actions';

const STEP_LABELS: Record<ResolutionUploadStep, string> = {
  signing: 'Preparing secure upload…',
  uploading: 'Uploading After photo…',
  saving: 'Saving resolution…',
};

export interface IssueActionsPanelProps {
  readonly issue: OfficerIssueDetail;
  readonly accessToken: string;
  readonly onUpdated: (updated: OfficerIssueDetail, meta: { rerouted: boolean; message: string }) => void;
}

export function IssueActionsPanel({ issue, accessToken, onUpdated }: IssueActionsPanelProps) {
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  // Acknowledge state
  const [ackNote, setAckNote] = React.useState('');

  // Start work state
  const [startNote, setStartNote] = React.useState('');

  // Assign / reroute state
  const isUnrouted = issue.departmentId === null;
  const [routingMode, setRoutingMode] = React.useState<'assign' | 'reroute'>(
    isUnrouted ? 'reroute' : 'assign',
  );
  const [routingOptions, setRoutingOptions] = React.useState<OfficerRoutingOptionsRes | null>(null);
  const [routingLoading, setRoutingLoading] = React.useState(false);
  const [selectedAssigneeId, setSelectedAssigneeId] = React.useState('');
  const [selectedDeptId, setSelectedDeptId] = React.useState('');
  const [routingReason, setRoutingReason] = React.useState('');

  // Resolution state
  const [photoFile, setPhotoFile] = React.useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = React.useState<string | null>(null);
  const [locationSource, setLocationSource] = React.useState<LocationSource>('gps');
  const [latInput, setLatInput] = React.useState(issue.location.lat.toFixed(5));
  const [lngInput, setLngInput] = React.useState(issue.location.lng.toFixed(5));
  const [gpsAccuracyM, setGpsAccuracyM] = React.useState<number | undefined>(undefined);
  const [gpsStatus, setGpsStatus] = React.useState<string | null>(null);
  const [resolutionNote, setResolutionNote] = React.useState('');
  const [uploadStep, setUploadStep] = React.useState<ResolutionUploadStep | null>(null);

  const actionable = isOfficerActionable(issue.verificationStatus);
  const showAck = actionable && canAcknowledge(issue.status);
  const showAssignOrReroute = actionable && canAssignOrReroute(issue.status);
  const showStartWork = actionable && canStartWork(issue.status);
  const showResolve = actionable && canResolve(issue.status);

  React.useEffect(() => {
    setRoutingMode(issue.departmentId === null ? 'reroute' : 'assign');
    setSelectedDeptId('');
    setSelectedAssigneeId(issue.assignedTo ?? '');
    setRoutingReason('');
    setLatInput(issue.location.lat.toFixed(5));
    setLngInput(issue.location.lng.toFixed(5));
  }, [issue.id, issue.departmentId, issue.assignedTo, issue.location.lat, issue.location.lng]);

  React.useEffect(() => {
    return () => {
      if (photoPreviewUrl) {
        URL.revokeObjectURL(photoPreviewUrl);
      }
    };
  }, [photoPreviewUrl]);

  React.useEffect(() => {
    if (!showAssignOrReroute) return;
    let active = true;
    async function loadOptions() {
      setRoutingLoading(true);
      try {
        const opts = await fetchRoutingOptions(issue.id, accessToken);
        if (!active) return;
        setRoutingOptions(opts);
      } catch {
        if (!active) return;
        setRoutingOptions(null);
      } finally {
        if (active) setRoutingLoading(false);
      }
    }
    void loadOptions();
    return () => {
      active = false;
    };
  }, [issue.id, issue.departmentId, accessToken, showAssignOrReroute]);

  function toErrorMessage(err: unknown, fallback: string): string {
    return err instanceof ApiClientError ? err.message : fallback;
  }

  async function handleAcknowledge() {
    setBusy('acknowledge');
    setActionError(null);
    setActionSuccess(null);
    try {
      const updated = await acknowledgeIssue(
        issue.id,
        ackNote.trim() ? { note: ackNote.trim() } : {},
        accessToken,
      );
      setAckNote('');
      setActionSuccess('Issue acknowledged.');
      onUpdated(updated, { rerouted: false, message: 'Issue acknowledged.' });
    } catch (err) {
      setActionError(toErrorMessage(err, 'Unable to acknowledge issue.'));
    } finally {
      setBusy(null);
    }
  }

  async function handleAssign() {
    if (!selectedAssigneeId) {
      setActionError('Select a staff member to assign.');
      return;
    }
    setBusy('assign');
    setActionError(null);
    setActionSuccess(null);
    try {
      const updated = await assignOrRerouteIssue(
        issue.id,
        {
          assigneeId: selectedAssigneeId,
          ...(routingReason.trim() ? { reason: routingReason.trim() } : {}),
        },
        accessToken,
      );
      setRoutingReason('');
      setActionSuccess('Issue assigned.');
      onUpdated(updated, { rerouted: false, message: 'Issue assigned.' });
    } catch (err) {
      setActionError(toErrorMessage(err, 'Unable to assign issue.'));
    } finally {
      setBusy(null);
    }
  }

  async function handleReroute() {
    if (!selectedDeptId) {
      setActionError('Select a target department.');
      return;
    }
    if (!routingReason.trim()) {
      setActionError('Provide a reason before rerouting to another department.');
      return;
    }
    setBusy('reroute');
    setActionError(null);
    setActionSuccess(null);
    try {
      const updated = await assignOrRerouteIssue(
        issue.id,
        {
          departmentId: selectedDeptId,
          reason: routingReason.trim(),
        },
        accessToken,
      );
      setRoutingReason('');
      const deptLabel = updated.departmentName ?? 'the selected department';
      onUpdated(updated, {
        rerouted: true,
        message: `Rerouted to ${deptLabel}. Assignee cleared and status reset to Open.`,
      });
    } catch (err) {
      setActionError(toErrorMessage(err, 'Unable to reroute issue.'));
    } finally {
      setBusy(null);
    }
  }

  async function handleStartWork() {
    setBusy('status');
    setActionError(null);
    setActionSuccess(null);
    try {
      const updated = await updateIssueStatus(
        issue.id,
        {
          to: 'in_progress',
          ...(startNote.trim() ? { note: startNote.trim() } : {}),
        },
        accessToken,
      );
      setStartNote('');
      setActionSuccess('Status updated to In Progress.');
      onUpdated(updated, { rerouted: false, message: 'Status updated to In Progress.' });
    } catch (err) {
      setActionError(toErrorMessage(err, 'Unable to update status.'));
    } finally {
      setBusy(null);
    }
  }

  function handlePhotoSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setActionError(null);
    if (!file) return;
    const validationErr = validateAfterPhotoFile(file);
    if (validationErr) {
      setActionError(validationErr);
      return;
    }
    if (photoPreviewUrl) {
      URL.revokeObjectURL(photoPreviewUrl);
    }
    setPhotoFile(file);
    setPhotoPreviewUrl(URL.createObjectURL(file));
  }

  function handleCaptureGps() {
    setActionError(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('GPS is unavailable in this browser. Switch to Manual location.');
      return;
    }
    setGpsStatus('Reading device GPS…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatInput(pos.coords.latitude.toFixed(5));
        setLngInput(pos.coords.longitude.toFixed(5));
        setGpsAccuracyM(Math.round(pos.coords.accuracy));
        setGpsStatus(`GPS captured (±${Math.round(pos.coords.accuracy)}m).`);
      },
      () => {
        setGpsStatus(
          'Location permission denied or unavailable. Switch to Manual location and include a note (min 10 chars).',
        );
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
    );
  }

  async function handleResolveSubmit(e: React.FormEvent) {
    e.preventDefault();
    setActionError(null);
    setActionSuccess(null);

    const check = validateResolutionDraft({
      file: photoFile,
      locationSource,
      lat: latInput,
      lng: lngInput,
      ...(locationSource === 'gps' && gpsAccuracyM !== undefined ? { accuracyM: gpsAccuracyM } : {}),
      note: resolutionNote,
    });
    if (!check.ok || !photoFile) {
      setActionError(check.ok ? 'Select an After photo first.' : check.error);
      return;
    }

    setBusy('resolve');
    try {
      const updated = await submitAfterPhotoResolution(
        {
          issueId: issue.id,
          accessToken,
          file: photoFile,
          locationSource,
          lat: check.lat,
          lng: check.lng,
          ...(check.accuracyM !== undefined ? { accuracyM: check.accuracyM } : {}),
          note: check.note,
          onStep: (step) => setUploadStep(step),
        },
        {
          signAfterUpload,
          uploadAfterPhotoToSignedUrl,
          resolveIssue,
        },
      );
      if (photoPreviewUrl) {
        URL.revokeObjectURL(photoPreviewUrl);
      }
      setPhotoFile(null);
      setPhotoPreviewUrl(null);
      setResolutionNote('');
      setActionSuccess('Issue resolved with After photo.');
      onUpdated(updated, { rerouted: false, message: 'Issue resolved with After photo.' });
    } catch (err) {
      setActionError(toErrorMessage(err, 'Unable to submit resolution. Please retry.'));
    } finally {
      setBusy(null);
      setUploadStep(null);
    }
  }

  if (!actionable) {
    return (
      <section className="rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
        Officer actions are unavailable until this issue is verified (`ai_verified`,
        `community_verified`, or `moderator_verified`).
      </section>
    );
  }

  const rerouteDepartments = (routingOptions?.departments ?? []).filter(
    (d) => d.id !== issue.departmentId,
  );
  const manualMinChars = locationSource === 'manual' ? 10 : 5;
  const trimmedResLen = resolutionNote.trim().length;

  return (
    <section className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-primary" />
        <h4 className="text-sm font-semibold text-foreground">Officer Actions</h4>
      </div>

      {actionError ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {actionError}
        </div>
      ) : null}

      {actionSuccess ? (
        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {actionSuccess}
        </div>
      ) : null}

      {/* Acknowledge */}
      {showAck ? (
        <div className="space-y-2 rounded-lg border border-border bg-card p-3">
          <p className="text-xs font-medium text-foreground">Acknowledge Issue</p>
          <Input
            value={ackNote}
            onChange={(e) => setAckNote(e.target.value)}
            placeholder="Optional public note (e.g. Crew scheduled for inspection)"
            maxLength={500}
            disabled={busy !== null}
          />
          <Button
            type="button"
            size="sm"
            className="w-full sm:w-auto"
            onClick={() => void handleAcknowledge()}
            disabled={busy !== null}
          >
            <CheckCircle2 className="mr-1.5 h-4 w-4" />
            {busy === 'acknowledge' ? 'Acknowledging…' : 'Acknowledge'}
          </Button>
        </div>
      ) : null}

      {/* Start Work */}
      {showStartWork ? (
        <div className="space-y-2 rounded-lg border border-border bg-card p-3">
          <p className="text-xs font-medium text-foreground">Start Field Work</p>
          <Input
            value={startNote}
            onChange={(e) => setStartNote(e.target.value)}
            placeholder="Optional public note (e.g. Team dispatched on site)"
            maxLength={500}
            disabled={busy !== null}
          />
          <Button
            type="button"
            size="sm"
            className="w-full sm:w-auto"
            onClick={() => void handleStartWork()}
            disabled={busy !== null}
          >
            <Play className="mr-1.5 h-4 w-4" />
            {busy === 'status' ? 'Updating…' : 'Mark In Progress'}
          </Button>
        </div>
      ) : null}

      {/* Resolution Drawer Section (mobile-responsive) */}
      {showResolve ? (
        <form
          onSubmit={(e) => void handleResolveSubmit(e)}
          className="space-y-3 rounded-lg border border-border bg-card p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-foreground">Resolve with After Photo</p>
            <span className="text-[11px] text-muted-foreground">JPEG · max 2 MB</span>
          </div>

          <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 px-4 py-4 text-center text-xs text-muted-foreground hover:bg-muted/60">
            <Camera className="h-5 w-5 text-primary" />
            <span>
              {photoFile ? `${photoFile.name} (${Math.round(photoFile.size / 1024)} KB)` : 'Tap to capture or select After photo'}
            </span>
            <input
              type="file"
              accept="image/jpeg"
              capture="environment"
              onChange={handlePhotoSelected}
              className="sr-only"
              disabled={busy !== null}
            />
          </label>

          {photoPreviewUrl ? (
            <div className="relative overflow-hidden rounded-lg border border-border">
              <img
                src={photoPreviewUrl}
                alt="After photo preview"
                className="h-44 w-full object-cover"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="absolute right-2 top-2 bg-card/90"
                disabled={busy !== null}
                onClick={() => {
                  URL.revokeObjectURL(photoPreviewUrl);
                  setPhotoPreviewUrl(null);
                  setPhotoFile(null);
                }}
              >
                Remove
              </Button>
            </div>
          ) : null}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={locationSource === 'gps' ? 'default' : 'outline'}
                disabled={busy !== null}
                onClick={() => {
                  setLocationSource('gps');
                  setActionError(null);
                }}
              >
                <MapPin className="mr-1 h-3.5 w-3.5" />
                Use GPS
              </Button>
              <Button
                type="button"
                size="sm"
                variant={locationSource === 'manual' ? 'default' : 'outline'}
                disabled={busy !== null}
                onClick={() => {
                  setLocationSource('manual');
                  setGpsAccuracyM(undefined);
                  setGpsStatus(null);
                  setActionError(null);
                }}
              >
                Manual Location
              </Button>
              {locationSource === 'gps' ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={handleCaptureGps}
                >
                  Capture current GPS
                </Button>
              ) : null}
            </div>

            {gpsStatus ? <p className="text-[11px] text-muted-foreground">{gpsStatus}</p> : null}

            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] text-muted-foreground">Latitude</label>
                <Input
                  value={latInput}
                  onChange={(e) => setLatInput(e.target.value)}
                  inputMode="decimal"
                  disabled={busy !== null}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-muted-foreground">Longitude</label>
                <Input
                  value={lngInput}
                  onChange={(e) => setLngInput(e.target.value)}
                  inputMode="decimal"
                  disabled={busy !== null}
                />
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="resolution-note" className="text-muted-foreground">
                Public resolution note{' '}
                {locationSource === 'manual' ? '(required, min 10 chars)' : '(min 5 chars)'}
              </label>
              <span
                className={
                  trimmedResLen < manualMinChars ? 'text-amber-600' : 'text-muted-foreground'
                }
              >
                {trimmedResLen}/500
              </span>
            </div>
            <textarea
              id="resolution-note"
              rows={3}
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              maxLength={500}
              disabled={busy !== null}
              placeholder={
                locationSource === 'manual'
                  ? 'Describe the repair and why manual coordinates were used (min 10 chars).'
                  : 'Describe the work completed.'
              }
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <Button type="submit" size="sm" className="w-full sm:w-auto" disabled={busy !== null}>
            {busy === 'resolve' && uploadStep ? STEP_LABELS[uploadStep] : 'Submit Resolution'}
          </Button>
        </form>
      ) : null}

      {/* Assign or Reroute */}
      {showAssignOrReroute ? (
        <div className="space-y-3 rounded-lg border border-border bg-card p-3">
          <div className="flex flex-wrap gap-2">
            {!isUnrouted ? (
              <Button
                type="button"
                size="sm"
                variant={routingMode === 'assign' ? 'default' : 'outline'}
                disabled={busy !== null}
                onClick={() => {
                  setRoutingMode('assign');
                  setActionError(null);
                }}
              >
                <UserPlus className="mr-1.5 h-3.5 w-3.5" />
                Assign Staff
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant={routingMode === 'reroute' ? 'default' : 'outline'}
              disabled={busy !== null}
              onClick={() => {
                setRoutingMode('reroute');
                setActionError(null);
              }}
            >
              <ArrowRightLeft className="mr-1.5 h-3.5 w-3.5" />
              {isUnrouted ? 'Route to Department' : 'Reroute Department'}
            </Button>
          </div>

          {routingLoading ? (
            <p className="text-xs text-muted-foreground">Loading routing options…</p>
          ) : routingMode === 'assign' && !isUnrouted ? (
            <div className="space-y-2">
              <select
                value={selectedAssigneeId}
                onChange={(e) => setSelectedAssigneeId(e.target.value)}
                disabled={busy !== null}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="">Select staff member…</option>
                {(routingOptions?.assignees ?? []).map((staff) => (
                  <option key={staff.id} value={staff.id}>
                    {staff.displayName} ({staff.role.replace('_', ' ')})
                  </option>
                ))}
              </select>
              <Input
                value={routingReason}
                onChange={(e) => setRoutingReason(e.target.value)}
                placeholder="Optional internal note"
                maxLength={300}
                disabled={busy !== null}
              />
              <Button
                type="button"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => void handleAssign()}
                disabled={busy !== null}
              >
                {busy === 'assign' ? 'Assigning…' : 'Assign'}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <select
                value={selectedDeptId}
                onChange={(e) => setSelectedDeptId(e.target.value)}
                disabled={busy !== null}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="">Select department…</option>
                {rerouteDepartments.map((dept) => (
                  <option key={dept.id} value={dept.id}>
                    {dept.name} ({dept.code})
                  </option>
                ))}
              </select>
              <Input
                value={routingReason}
                onChange={(e) => setRoutingReason(e.target.value)}
                placeholder="Required reason for routing/rerouting"
                maxLength={300}
                disabled={busy !== null}
              />
              <p className="text-[11px] text-muted-foreground">
                Rerouting clears the current assignee and resets the status to Open.
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full sm:w-auto"
                onClick={() => void handleReroute()}
                disabled={busy !== null}
              >
                {busy === 'reroute'
                  ? 'Rerouting…'
                  : isUnrouted
                    ? 'Route Issue'
                    : 'Confirm Reroute'}
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {!showAck && !showStartWork && !showResolve && !showAssignOrReroute ? (
        <p className="text-xs text-muted-foreground">
          No further officer transitions are available from status{' '}
          <span className="font-medium text-foreground">{issue.status}</span>.
        </p>
      ) : null}
    </section>
  );
}
