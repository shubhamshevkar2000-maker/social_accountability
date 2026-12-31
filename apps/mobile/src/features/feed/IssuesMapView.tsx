import type { IssueCard } from '@civicpulse/shared';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { CATEGORY_LABELS } from '../report/types';
import { IssueCardItem } from './IssueCardItem';

export interface IssuesMapViewProps {
  centerLat: number;
  centerLng: number;
  radiusM: number;
  issues: IssueCard[];
  isLoading: boolean;
  onPressIssue?: (issue: IssueCard) => void;
}

function getPinColor(issue: IssueCard): string {
  if (issue.status === 'resolved' || issue.status === 'closed') {
    return '#059669'; // emerald
  }
  if (issue.severity !== null && issue.severity >= 4) {
    return '#dc2626'; // red for high severity hazards
  }
  if (issue.status === 'in_progress' || issue.status === 'assigned') {
    return '#2563eb'; // blue
  }
  if (
    issue.verificationStatus === 'pending_verification' ||
    issue.verificationStatus === 'needs_community_verification'
  ) {
    return '#d97706'; // amber
  }
  return '#475569'; // slate
}

/**
 * Generates self-contained OpenStreetMap + Leaflet HTML for Expo Go SDK 58 WebView
 * (zero Google Maps API key required). Check OSM tile usage policy before pilot traffic (docs/02 §1).
 */
function buildLeafletHtml(
  centerLat: number,
  centerLng: number,
  radiusM: number,
  issues: IssueCard[],
): string {
  const markers = issues.map((issue) => ({
    id: issue.id,
    lat: issue.location.lat,
    lng: issue.location.lng,
    color: getPinColor(issue),
    label: issue.category ? CATEGORY_LABELS[issue.category] : 'Civic issue',
  }));
  const payload = JSON.stringify({ centerLat, centerLng, radiusM, markers }).replace(
    /</g,
    '\\u003c',
  );

  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
    <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
    <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
    <style>
      html, body, #map { height: 100%; width: 100%; margin: 0; padding: 0; background: #e2e8f0; }
      .cp-pin { width: 18px; height: 18px; border-radius: 9px; border: 2px solid #ffffff; box-shadow: 0 1px 4px rgba(0,0,0,0.4); }
    </style>
  </head>
  <body>
    <div id="map"></div>
    <script>
      (function () {
        var data = ${payload};
        var map = L.map('map', { zoomControl: true }).setView([data.centerLat, data.centerLng], 14);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap contributors'
        }).addTo(map);
        L.circle([data.centerLat, data.centerLng], {
          radius: data.radiusM,
          color: '#047857',
          weight: 1.5,
          fillColor: '#10b981',
          fillOpacity: 0.08
        }).addTo(map);
        data.markers.forEach(function (m) {
          var icon = L.divIcon({
            className: '',
            html: '<div class="cp-pin" style="background:' + m.color + ';"></div>',
            iconSize: [18, 18],
            iconAnchor: [9, 9]
          });
          L.marker([m.lat, m.lng], { icon: icon })
            .addTo(map)
            .on('click', function () {
              if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
                window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'select', id: m.id }));
              }
            });
        });
      })();
    </script>
  </body>
</html>`;
}

export function IssuesMapView({
  centerLat,
  centerLng,
  radiusM,
  issues,
  isLoading,
  onPressIssue,
}: IssuesMapViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const selectedIssue = useMemo(
    () => (selectedId ? issues.find((item) => item.id === selectedId) ?? null : null),
    [issues, selectedId],
  );

  const html = useMemo(
    () => buildLeafletHtml(centerLat, centerLng, radiusM, issues),
    [centerLat, centerLng, radiusM, issues],
  );

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const parsed = JSON.parse(event.nativeEvent.data) as { type?: string; id?: string };
      if (parsed.type === 'select' && typeof parsed.id === 'string') {
        setSelectedId(parsed.id);
      }
    } catch {
      // Ignore malformed WebView messages.
    }
  };

  return (
    <View className="flex-1 bg-slate-200">
      <WebView
        source={{ html }}
        originWhitelist={['*']}
        onMessage={handleMessage}
        javaScriptEnabled
        domStorageEnabled
        style={{ flex: 1 }}
      />

      {isLoading ? (
        <View
          testID="map-loading-overlay"
          className="absolute inset-x-4 top-3 flex-row items-center gap-2 self-start rounded-full bg-white/95 px-3 py-1.5"
        >
          <ActivityIndicator size="small" color="#047857" />
          <Text className="text-xs font-medium text-slate-700">Loading nearby pins…</Text>
        </View>
      ) : null}

      {!isLoading && issues.length === 0 ? (
        <View
          testID="map-empty-overlay"
          className="absolute inset-x-6 top-6 items-center rounded-2xl border border-slate-200 bg-white/95 p-4"
        >
          <Text className="text-sm font-semibold text-slate-800">No issues in this radius</Text>
          <Text className="mt-1 text-center text-xs text-slate-600">
            Try expanding the radius or switching categories.
          </Text>
        </View>
      ) : null}

      {issues.length > 0 && !selectedIssue ? (
        <View className="border-t border-slate-200 bg-white/95 px-3 py-2.5">
          <Text className="mb-1.5 text-[11px] font-semibold text-slate-600">
            {issues.length} {issues.length === 1 ? 'pin' : 'pins'} in view — tap a marker or pin:
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2">
            {issues.map((issue) => (
              <Pressable
                key={issue.id}
                accessibilityRole="button"
                testID={`map-pin-${issue.id}`}
                onPress={() => setSelectedId(issue.id)}
                className="flex-row items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 py-1.5"
              >
                <View
                  style={{ backgroundColor: getPinColor(issue) }}
                  className="h-2.5 w-2.5 rounded-full"
                />
                <Text className="text-xs font-medium text-slate-800">
                  {issue.category ? CATEGORY_LABELS[issue.category] : 'Civic issue'}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {selectedIssue ? (
        <View
          testID="map-preview-card"
          className="border-t border-slate-200 bg-slate-50 px-3 pb-4 pt-2.5"
        >
          <View className="mb-1.5 flex-row items-center justify-between px-1">
            <Text className="text-xs font-semibold text-slate-700">Selected issue</Text>
            <Pressable
              accessibilityRole="button"
              testID="map-preview-close"
              onPress={() => setSelectedId(null)}
            >
              <Text className="text-xs font-semibold text-emerald-700">Close</Text>
            </Pressable>
          </View>
          <IssueCardItem issue={selectedIssue} onPress={onPressIssue} />
        </View>
      ) : null}
    </View>
  );
}
