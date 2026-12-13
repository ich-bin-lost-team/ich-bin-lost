const QUESTION_CATEGORIES = [
  { id: "concept", label: "Begriff unklar" },
  { id: "pace", label: "Zu schnell" },
  { id: "example", label: "Beispiel fehlt" },
  { id: "context", label: "Kontext nicht verstanden" },
  { id: "other", label: "Sonstiges" }
];

function buildChartData({ title, subtitle, startedAt, endedAt, counts, threshold, liveCount }) {
  const slotSeconds = 30 * 60;
  const last = Math.floor(new Date(endedAt).getTime() / 1000 / slotSeconds) * slotSeconds;
  const first = Math.floor(new Date(startedAt).getTime() / 1000 / slotSeconds) * slotSeconds;
  const oldest = Math.max(first, last - 47 * slotSeconds);
  const countsBySlot = new Map(counts.map(({ slot, count }) => [slot, count]));
  const slotValues = [];
  for (let slot = oldest; slot <= last; slot += slotSeconds) {
    const count = countsBySlot.get(slot) || 0;
    slotValues.push({
      label: formatTime(slot * 1000) + "\n" + formatTime((slot + slotSeconds) * 1000),
      value: count,
      isStorm: count >= threshold
    });
  }
  if (oldest > first) subtitle += " · Letzte 24 Stunden";

  const segments = liveCount == null
    ? slotValues
    : [
        ...slotValues,
        {
          label: "LIVE",
          value: liveCount,
          isStorm: liveCount >= threshold,
          isLive: true
        }
      ];

  const rawPeakValue = Math.max(
    threshold,
    ...segments.map((segment) => segment.value),
    1
  );
  const maxValue = buildChartCeiling(rawPeakValue);

  return {
    title,
    subtitle,
    threshold,
    maxValue,
    yAxis: buildYAxis(maxValue),
    segments
  };
}

function buildChartCeiling(value) {
  const target = Math.max(4, value + Math.max(1, Math.ceil(value * 0.2)));
  if (target <= 8) {
    return Math.ceil(target / 2) * 2;
  }
  if (target <= 20) {
    return Math.ceil(target / 5) * 5;
  }
  return Math.ceil(target / 10) * 10;
}

function buildYAxis(maxValue) {
  const top = Math.max(4, maxValue);
  return [top, Math.ceil(top * 0.66), Math.ceil(top * 0.33), 0];
}

function buildLecturesCsv(lectures, includeHeader = true) {
  const header = [
    "Vorlesung",
    "Start",
    "Ende",
    "Zeitpunkt",
    "Fragetyp",
    "Lost-Level",
    "Folie",
    "Kommentar"
  ];

  const rows = lectures.flatMap((lecture) => {
    const submissions = Array.isArray(lecture.submissions) ? lecture.submissions : [];
    if (submissions.length === 0) {
      return [[
        lecture.courseName,
        lecture.startedAt,
        lecture.endedAt,
        "",
        "",
        "",
        "",
        "Keine Rueckmeldungen"
      ]];
    }

    return submissions.map((submission) => [
      lecture.courseName,
      lecture.startedAt,
      lecture.endedAt,
      submission.createdAt,
      getCategoryLabel(submission.categoryId),
      submission.level,
      submission.slide || "",
      submission.comment || ""
    ]);
  });

  return (includeHeader ? [header, ...rows] : rows).map(toCsvLine).join("\r\n");
}

function toCsvLine(columns) {
  return columns.map((value) => {
    const raw = String(value ?? "");
    const normalized = typeof value === "string" && /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(raw)
      ? "'" + raw
      : raw;
    return `"${normalized.replaceAll('"', '""')}"`;
  }).join(";");
}

function getCategoryLabel(categoryId) {
  return QUESTION_CATEGORIES.find((entry) => entry.id === categoryId)?.label || "Unbekannt";
}

function formatTime(isoString) {
  return new Date(isoString).toLocaleTimeString("de-DE", {
    timeZone: "Europe/Berlin",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatDate(isoString) {
  return new Date(isoString).toLocaleDateString("de-DE", {
    timeZone: "Europe/Berlin",
    weekday: "short",
    day: "2-digit",
    month: "2-digit"
  });
}

module.exports = { QUESTION_CATEGORIES, buildChartData, buildLecturesCsv, getCategoryLabel, formatTime, formatDate };
