const appState = {
  studentClientId: readSessionValue("ibl-client-id") || randomId(),
  studentSocket: null,
  studentStatusTimer: null,
  pendingSubmission: null,
  lecturerToken: readSessionValue("ibl-lecturer-token"),
  lecturerSocket: null,
  lectureId: "",
  watchedId: null,
  roomsRequest: 0,
  archiveRequest: 0,
  archivePage: 1
};

const elements = Object.fromEntries([...document.querySelectorAll("[id]")].map((element) => [element.id, element]));
const {
  studentView, lecturerView, studentNavBtn, lecturerNavBtn, lostBtn, lostForm, cancelLostBtn,
  submitLostBtn, lostSlider, sliderBadge, questionTypeInput, slideInput, commentInput,
  currentCourse, sessionCodeText, connectedStudentsCount, recentLostCount, averageLostLabel,
  studentConnectionStatus, studentSessionInfo, leaveSessionBtn, joinForm, joinCodeInput,
  lecturerLock, lockPassword, lockFeedback, unlockLecturerBtn, cancelLockBtn, logoutBtn,
  createSessionForm, newCourseInput, createSessionBtn, endLectureBtn, endLectureDialog, courseEditor, saveCourseBtn,
  courseNameInput, sessionPicker, liveSessionDetail, lecturerStatus, downloadAllLecturesBtn,
  clockValue, sessionStartValue, teacherConnectedCount, teacherTotalSignals, teacherAverageLost,
  teacherSessionCode, stormThresholdValue, qrCodeImage, joinUrlLink, liveChart, feedbackTableBody,
  archivePagination, archivePageLabel, previousArchiveBtn, nextArchiveBtn
} = elements;
const studentStage = document.querySelector(".studentStage");
const lectureOverviewMount = elements.weeklyCharts;
const tabButtons = [...document.querySelectorAll(".tabBtn")];
const codePattern = /^[A-HJ-NP-Z2-9]{6}$/;

storeSessionValue("ibl-client-id", appState.studentClientId);
bindEvents();
syncSliderVisual();
startClock();

const incomingCode = new URLSearchParams(location.search).get("session");
if (incomingCode) joinSession(incomingCode);
else setStudentStatus("Scanne den QR-Code der Vorlesung oder öffne den Join-Link.");
if (appState.lecturerToken && !incomingCode) {
  showView("lecturer");
  connectLecturer();
}

function bindEvents() {
  studentNavBtn.addEventListener("click", () => showView("student"));
  lecturerNavBtn.addEventListener("click", () => {
    if (appState.lecturerToken) showView("lecturer");
    else openLecturerLock();
  });
  joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    joinSession(joinCodeInput.value);
  });
  leaveSessionBtn.addEventListener("click", () => {
    leaveSession();
    joinCodeInput.value = "";
    joinCodeInput.focus();
  });
  lostBtn.addEventListener("click", () => {
    studentStage.classList.add("form-open");
    lostForm.classList.remove("hidden");
    lostSlider.focus();
  });
  cancelLostBtn.addEventListener("click", () => {
    resetStudentForm();
    lostBtn.focus();
  });
  submitLostBtn.addEventListener("click", sendLostSignal);
  lostSlider.addEventListener("input", syncSliderVisual);
  unlockLecturerBtn.addEventListener("click", unlockLecturer);
  cancelLockBtn.addEventListener("click", closeLecturerLock);
  lecturerLock.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeLecturerLock();
    if (event.key === "Enter" && event.target === lockPassword) unlockLecturer();
    if (event.key !== "Tab") return;
    if (event.shiftKey && event.target === lockPassword) {
      event.preventDefault();
      (unlockLecturerBtn.disabled ? cancelLockBtn : unlockLecturerBtn).focus();
    } else if (!event.shiftKey && (event.target === unlockLecturerBtn || (unlockLecturerBtn.disabled && event.target === cancelLockBtn))) {
      event.preventDefault();
      lockPassword.focus();
    }
  });
  logoutBtn.addEventListener("click", logout);
  createSessionForm.addEventListener("submit", createSession);
  courseEditor.addEventListener("submit", saveCourseName);
  endLectureBtn.addEventListener("click", () => {
    if (!appState.lectureId) return;
    endLectureDialog.dataset.sessionId = appState.lectureId;
    endLectureDialog.returnValue = "";
    endLectureDialog.showModal();
  });
  endLectureDialog.addEventListener("close", () => {
    if (endLectureDialog.returnValue === "end") endLecture(endLectureDialog.dataset.sessionId);
  });
  sessionPicker.addEventListener("change", () => selectSession(sessionPicker.value));
  downloadAllLecturesBtn.addEventListener("click", () => downloadLecturesCsv());
  previousArchiveBtn.addEventListener("click", () => loadArchive(appState.archivePage - 1));
  nextArchiveBtn.addEventListener("click", () => loadArchive(appState.archivePage + 1));
  tabButtons.forEach((button) => button.addEventListener("click", () => showTab(button.dataset.target)));
}

function showView(view) {
  const isStudent = view === "student";
  studentView.classList.toggle("hidden", !isStudent);
  lecturerView.classList.toggle("hidden", isStudent);
  studentNavBtn.classList.toggle("active", isStudent);
  lecturerNavBtn.classList.toggle("active", !isStudent);
  studentNavBtn.setAttribute("aria-pressed", isStudent);
  lecturerNavBtn.setAttribute("aria-pressed", !isStudent);
}

function showTab(id) {
  tabButtons.forEach((button) => {
    const active = button.dataset.target === id;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active);
    elements[button.dataset.target].classList.toggle("hidden", !active);
  });
  if (id === "weeklySection") loadArchive(appState.archivePage);
}

function joinSession(value) {
  const code = value.trim().toUpperCase();
  if (!codePattern.test(code)) {
    setStudentStatus("Bitte gib einen gültigen sechsstelligen Sitzungscode ein.", "error");
    return;
  }
  if (!window.io) {
    setStudentStatus("Verbindung fehlgeschlagen. Bitte lade die Seite neu.", "error");
    return;
  }
  leaveSession({ clearUrl: false });
  joinCodeInput.value = code;
  const socket = window.io({
    forceNew: true,
    auth: { role: "student", code, clientId: appState.studentClientId }
  });
  appState.studentSocket = socket;
  socket.on("connect", () => {
    const url = new URL(location.href);
    url.searchParams.set("session", code);
    history.replaceState(null, "", url);
    joinForm.classList.add("hidden");
    studentSessionInfo.classList.remove("hidden");
    sessionCodeText.textContent = code;
    setStudentStatus("Mit aktiver Sitzung verbunden.", "ok");
  });
  socket.on("student:update", (summary) => {
    currentCourse.textContent = summary.courseName;
    sessionCodeText.textContent = summary.sessionCode;
    connectedStudentsCount.textContent = String(summary.connectedStudents);
    recentLostCount.textContent = String(summary.recentLostCount);
    averageLostLabel.textContent = Number(summary.averageLost).toFixed(1);
  });
  socket.on("connect_error", (error) => {
    if (error.message === "session_unavailable" || !socket.active) {
      leaveSession();
      setStudentStatus("Diese Sitzung ist nicht aktiv. Bitte prüfe den Code.", "error");
    } else {
      setStudentStatus("Verbindung fehlgeschlagen. Neuer Versuch läuft.", "error");
    }
  });
  socket.on("disconnect", () => {
    if (appState.studentSocket === socket) {
      setStudentStatus("Verbindung unterbrochen.", "error");
    }
  });
  socket.on("session:ended", () => {
    leaveSession();
    resetStudentForm();
    joinCodeInput.value = "";
    setStudentStatus("Die Vorlesung wurde beendet.", "ok");
  });
}

function leaveSession({ clearUrl = true } = {}) {
  const socket = appState.studentSocket;
  appState.studentSocket = null;
  socket?.disconnect();
  appState.pendingSubmission = null;
  currentCourse.textContent = "";
  sessionCodeText.textContent = "";
  joinForm.classList.remove("hidden");
  studentSessionInfo.classList.add("hidden");
  connectedStudentsCount.textContent = "0";
  recentLostCount.textContent = "0";
  averageLostLabel.textContent = "0.0";
  submitLostBtn.disabled = false;
  cancelLostBtn.disabled = false;
  const url = new URL(location.href);
  if (clearUrl && url.searchParams.has("session")) {
    url.searchParams.delete("session");
    history.replaceState(null, "", url);
  }
}

async function sendLostSignal() {
  const socket = appState.studentSocket;
  if (!socket?.connected) {
    setStudentStatus("Noch nicht mit einer aktiven Sitzung verbunden.", "error");
    return;
  }
  if (!slideInput.reportValidity()) return;
  const payload = {
    categoryId: questionTypeInput.value,
    level: Number(lostSlider.value),
    slide: slideInput.value ? Number(slideInput.value) : null,
    comment: commentInput.value.trim()
  };
  const key = JSON.stringify(payload);
  if (appState.pendingSubmission?.key !== key) {
    appState.pendingSubmission = { key, id: randomId() };
  }
  submitLostBtn.disabled = true;
  cancelLostBtn.disabled = true;
  try {
    const result = await socket.timeout(4000).emitWithAck("student:submit", {
      id: appState.pendingSubmission.id, ...payload
    });
    if (socket !== appState.studentSocket) return;
    if (!result?.ok) {
      setStudentStatus(result?.error === "rate" ? "Bitte warte einen Moment." : "Die Rückmeldung konnte nicht gesendet werden.", "error");
      return;
    }
    resetStudentForm();
    lostBtn.focus();
    setStudentStatus("Rückmeldung gesendet.", "ok");
  } catch {
    if (socket === appState.studentSocket) {
      setStudentStatus("Keine Bestätigung erhalten. Bitte versuche es erneut.", "error");
    }
  } finally {
    if (socket === appState.studentSocket) {
      submitLostBtn.disabled = false;
      cancelLostBtn.disabled = false;
    }
  }
}

function resetStudentForm() {
  appState.pendingSubmission = null;
  commentInput.value = "";
  slideInput.value = "";
  questionTypeInput.value = "concept";
  lostSlider.value = "5";
  syncSliderVisual();
  studentStage.classList.remove("form-open");
  lostForm.classList.add("hidden");
}

function setStudentStatus(message, kind = "") {
  clearTimeout(appState.studentStatusTimer);
  studentConnectionStatus.textContent = message;
  studentConnectionStatus.classList.toggle("error", kind === "error");
  studentConnectionStatus.classList.toggle("ok", kind === "ok");
  appState.studentStatusTimer = setTimeout(() => {
    studentConnectionStatus.textContent = "";
    studentConnectionStatus.classList.remove("error", "ok");
  }, 1000);
}

function openLecturerLock() {
  lockFeedback.textContent = "";
  lockPassword.value = "";
  lecturerLock.classList.remove("hidden");
  lockPassword.focus();
}

function closeLecturerLock() {
  lecturerLock.classList.add("hidden");
  lecturerNavBtn.focus();
}

async function unlockLecturer() {
  if (!lockPassword.value || unlockLecturerBtn.disabled) return;
  unlockLecturerBtn.disabled = true;
  lockFeedback.textContent = "";
  try {
    const response = await fetch("/api/lecturer/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: lockPassword.value })
    });
    if (!response.ok) {
      lockFeedback.textContent = response.status === 429
        ? "Zu viele Versuche. Bitte warte und versuche es später erneut."
        : response.status === 401 ? "Falsches Passwort." : "Die Anmeldung ist gerade nicht möglich.";
      return;
    }
    const { token } = await response.json();
    appState.lecturerToken = token;
    storeSessionValue("ibl-lecturer-token", token);
    lockPassword.value = "";
    closeLecturerLock();
    showView("lecturer");
    newCourseInput.focus();
    connectLecturer();
  } catch {
    lockFeedback.textContent = "Verbindung fehlgeschlagen.";
  } finally {
    unlockLecturerBtn.disabled = false;
  }
}

async function lecturerFetch(url, options = {}) {
  const token = appState.lecturerToken;
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {})
    }
  });
  if (response.status === 401 && token === appState.lecturerToken) {
    clearLecturer();
    openLecturerLock();
    lockFeedback.textContent = "Bitte melde dich erneut an.";
  }
  if (!response.ok || token !== appState.lecturerToken) {
    throw new Error(`Request failed (${response.status})`);
  }
  return response;
}

function connectLecturer() {
  if (!window.io) {
    lecturerStatus.textContent = "Live-Verbindung nicht verfügbar. Bitte lade die Seite neu.";
    return;
  }
  const socket = window.io({
    forceNew: true,
    auth: { role: "lecturer", token: appState.lecturerToken }
  });
  appState.lecturerSocket = socket;
  socket.on("connect", () => {
    appState.watchedId = null;
    lecturerStatus.textContent = "";
    refreshRooms();
  });
  socket.on("rooms:changed", () => {
    refreshRooms();
    if (!elements.weeklySection.classList.contains("hidden")) loadArchive(appState.archivePage);
  });
  socket.on("lecturer:update", (snapshot) => {
    if (snapshot.id === appState.lectureId) renderLecturerSnapshot(snapshot);
  });
  socket.on("connect_error", (error) => {
    if (error.message === "unauthorized") {
      clearLecturer();
      openLecturerLock();
      lockFeedback.textContent = "Bitte melde dich erneut an.";
    } else {
      lecturerStatus.textContent = "Live-Verbindung unterbrochen. Neuer Versuch läuft.";
    }
  });
  socket.on("disconnect", (reason) => {
    if (appState.lecturerSocket !== socket) return;
    if (reason === "io server disconnect") {
      if (logoutBtn.disabled) return;
      clearLecturer();
      openLecturerLock();
      lockFeedback.textContent = "Bitte melde dich erneut an.";
    } else {
      lecturerStatus.textContent = "Live-Verbindung unterbrochen. Neuer Versuch läuft.";
    }
  });
}

async function logout() {
  logoutBtn.disabled = true;
  try {
    await lecturerFetch("/api/lecturer/logout", { method: "POST" });
    clearLecturer();
  } catch {
    if (appState.lecturerToken) lecturerStatus.textContent = "Abmeldung fehlgeschlagen. Bitte versuche es erneut.";
  } finally {
    logoutBtn.disabled = false;
  }
}

function clearLecturer() {
  const socket = appState.lecturerSocket;
  appState.lecturerSocket = null;
  socket?.disconnect();
  appState.lecturerToken = "";
  storeSessionValue("ibl-lecturer-token", "");
  appState.roomsRequest += 1;
  appState.archiveRequest += 1;
  appState.archivePage = 1;
  appState.lectureId = "";
  appState.watchedId = null;
  liveSessionDetail.classList.add("hidden");
  if (endLectureDialog.open) endLectureDialog.close();
  liveChart.replaceChildren();
  feedbackTableBody.replaceChildren();
  lectureOverviewMount.replaceChildren();
  qrCodeImage.removeAttribute("src");
  joinUrlLink.removeAttribute("href");
  joinUrlLink.textContent = "";
  lecturerStatus.textContent = "";
  showTab("liveSection");
  showView("student");
}

async function refreshRooms() {
  const request = ++appState.roomsRequest;
  try {
    const response = await lecturerFetch("/api/lecturer/sessions");
    const rooms = await response.json();
    if (request !== appState.roomsRequest) return;
    const selected = rooms.find(({ id }) => id === appState.lectureId) || rooms[0];
    sessionPicker.replaceChildren(...(rooms.length
      ? rooms.map(({ courseName, code, id }) => new Option(`${courseName} · ${code}`, id))
      : [new Option("Keine aktive Sitzung", "")]));
    sessionPicker.disabled = rooms.length === 0;
    selectSession(selected?.id || "");
  } catch {
    if (request === appState.roomsRequest && appState.lecturerToken) {
      lecturerStatus.textContent = "Die aktiven Sitzungen konnten nicht geladen werden.";
    }
  }
}

function selectSession(id) {
  if (id !== appState.lectureId || !id) liveSessionDetail.classList.add("hidden");
  appState.lectureId = id;
  sessionPicker.value = id;
  if (appState.lecturerSocket?.connected && appState.watchedId !== id) {
    appState.watchedId = id;
    appState.lecturerSocket.emit("session:watch", id);
  }
}

async function createSession(event) {
  event.preventDefault();
  if (!newCourseInput.value.trim()) return;
  createSessionBtn.disabled = true;
  try {
    const response = await lecturerFetch("/api/lecturer/sessions", {
      method: "POST", body: JSON.stringify({ courseName: newCourseInput.value })
    });
    const { id } = await response.json();
    selectSession(id);
    newCourseInput.value = "";
    showTab("liveSection");
    await refreshRooms();
  } catch {
    if (appState.lecturerToken) lecturerStatus.textContent = "Die Sitzung konnte nicht gestartet werden.";
  } finally {
    createSessionBtn.disabled = false;
  }
}

async function saveCourseName(event) {
  event.preventDefault();
  if (!appState.lectureId || !courseNameInput.value.trim()) return;
  saveCourseBtn.disabled = true;
  try {
    await lecturerFetch(`/api/lecturer/sessions/${appState.lectureId}`, {
      method: "PATCH", body: JSON.stringify({ courseName: courseNameInput.value })
    });
  } catch {
    if (appState.lecturerToken) lecturerStatus.textContent = "Der Vorlesungsname konnte nicht gespeichert werden.";
  } finally {
    saveCourseBtn.disabled = false;
  }
}

async function endLecture(id) {
  endLectureBtn.disabled = true;
  try {
    await lecturerFetch(`/api/lecturer/sessions/${id}/end`, { method: "POST" });
    if (appState.lectureId === id) selectSession("");
    lecturerStatus.textContent = "Die Vorlesung wurde beendet und archiviert.";
    appState.archivePage = 1;
    await refreshRooms();
  } catch {
    if (appState.lecturerToken) lecturerStatus.textContent = "Die Vorlesung konnte nicht beendet werden.";
  } finally {
    endLectureBtn.disabled = false;
  }
}

function renderLecturerSnapshot(snapshot) {
  const updatingRoom = liveSessionDetail.classList.contains("hidden");
  liveSessionDetail.classList.remove("hidden");
  if (updatingRoom || document.activeElement !== courseNameInput) courseNameInput.value = snapshot.courseName;
  teacherConnectedCount.textContent = String(snapshot.connectedStudents);
  teacherTotalSignals.textContent = String(snapshot.totalSignals);
  teacherAverageLost.textContent = Number(snapshot.averageLost).toFixed(1);
  teacherSessionCode.textContent = snapshot.sessionCode;
  stormThresholdValue.textContent = String(snapshot.stormThreshold);
  sessionStartValue.textContent = `Sitzungsstart ${formatClock(snapshot.startedAt)}`;
  const url = snapshot.joinUrl || new URL(`/?session=${snapshot.sessionCode}`, location.origin).href;
  joinUrlLink.href = url;
  joinUrlLink.textContent = url;
  const qrPath = `/api/session/qr.svg?session=${snapshot.sessionCode}`;
  if (qrCodeImage.getAttribute("src") !== qrPath) qrCodeImage.setAttribute("src", qrPath);
  renderChartMount(liveChart, snapshot.currentSessionChart, "Noch keine Zeitreihe verfügbar.");
  renderFeedbackTable(snapshot.liveFeedback);
}

async function loadArchive(page) {
  const request = ++appState.archiveRequest;
  try {
    const response = await lecturerFetch(`/api/lectures?page=${page}`);
    const { lectures, hasNext } = await response.json();
    if (request !== appState.archiveRequest) return;
    appState.archivePage = page;
    renderLectureOverview(lectures);
    downloadAllLecturesBtn.disabled = !lectures.length && page === 1;
    archivePagination.classList.toggle("hidden", page === 1 && !hasNext);
    previousArchiveBtn.disabled = page === 1;
    nextArchiveBtn.disabled = !hasNext;
    archivePageLabel.textContent = `Seite ${page}`;
  } catch {
    if (request === appState.archiveRequest && appState.lecturerToken) {
      lecturerStatus.textContent = "Das Archiv konnte nicht geladen werden.";
    }
  }
}

async function downloadLecturesCsv(lectureId = "") {
  const suffix = lectureId ? `?lectureId=${encodeURIComponent(lectureId)}` : "";
  try {
    const response = await lecturerFetch(`/api/lectures/export${suffix}`);
    const downloadUrl = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = downloadUrl;
    anchor.download = lectureId ? `vorlesung-${lectureId}.csv` : "vorlesungsarchiv.csv";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
  } catch {
    if (appState.lecturerToken) lecturerStatus.textContent = "Die CSV-Datei konnte nicht heruntergeladen werden.";
  }
}

function syncSliderVisual() {
  document.documentElement.style.setProperty("--slider-fill", `${Number(lostSlider.value) * 10}%`);
  sliderBadge.textContent = `${lostSlider.value} / 10`;
}

function startClock() {
  const renderTime = () => {
    clockValue.textContent = new Date().toLocaleTimeString("de-DE", {
      hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Europe/Berlin"
    });
  };
  renderTime();
  setInterval(renderTime, 1000);
}

function readSessionValue(key) {
  try {
    return sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function storeSessionValue(key, value) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // The current page can still join and manage sessions with storage disabled.
  }
}

function randomId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5");
}


function renderFeedbackTable(rows) {
  if (!feedbackTableBody) {
    return;
  }

  feedbackTableBody.innerHTML = "";

  if (!rows || rows.length === 0) {
    const emptyRow = document.createElement("tr");
    emptyRow.innerHTML = '<td colspan="5"><div class="emptyState">Noch keine Rueckmeldungen in dieser Sitzung.</div></td>';
    feedbackTableBody.appendChild(emptyRow);
    return;
  }

  rows.forEach((item) => {
    const row = document.createElement("tr");
    if (item.level >= 8) {
      row.classList.add("critical");
    }

    const timeCell = document.createElement("td");
    timeCell.textContent = item.timeLabel;
    const typeCell = document.createElement("td");
    typeCell.textContent = item.categoryLabel;
    const slideCell = document.createElement("td");
    slideCell.textContent = item.slideLabel;
    const levelCell = document.createElement("td");
    const badge = document.createElement("span");
    badge.className = "lostLevelBadge";
    badge.textContent = `${item.level}/10`;
    levelCell.appendChild(badge);
    const commentCell = document.createElement("td");
    commentCell.textContent = item.commentLabel;

    row.append(timeCell, typeCell, slideCell, levelCell, commentCell);
    feedbackTableBody.appendChild(row);
  });
}

function renderLectureOverview(lectures) {
  if (!lectureOverviewMount) {
    return;
  }

  lectureOverviewMount.innerHTML = "";

  if (!lectures.length) {
    lectureOverviewMount.innerHTML = '<div class="emptyState">Noch keine abgeschlossenen Vorlesungen gespeichert.</div>';
    return;
  }

  lectures.forEach((lecture) => {
    const card = document.createElement("article");
    card.className = "historyCard";

    const header = document.createElement("div");
    header.className = "historyHeader";
    const details = document.createElement("div");
    const title = document.createElement("h3");
    title.className = "historyTitle";
    title.textContent = lecture.courseName;
    const date = document.createElement("p");
    date.className = "historyDate";
    date.textContent = formatDateTimeRange(lecture.startedAt, lecture.endedAt);
    details.append(title, date);
    const download = document.createElement("button");
    download.className = "secondaryBtn historyDownloadBtn";
    download.type = "button";
    download.textContent = "CSV";
    download.setAttribute("aria-label", `CSV herunterladen für ${lecture.courseName}`);
    download.addEventListener("click", () => {
      downloadLecturesCsv(lecture.id);
    });
    header.append(details, download);

    const stats = document.createElement("div");
    stats.className = "historyStats";
    stats.innerHTML = `
      <div class="historyStat"><span>Signale</span><strong>${lecture.totalSignals}</strong></div>
      <div class="historyStat"><span>Durchschnitt</span><strong>${Number(lecture.averageLost).toFixed(1)}</strong></div>
      <div class="historyStat"><span>Lost-Strom</span><strong>${lecture.threshold}</strong></div>
    `;

    const categories = document.createElement("div");
    categories.className = "historyCategories";
    (lecture.topCategories || []).forEach((entry) => {
      const chip = document.createElement("div");
      chip.className = "categoryChip";
      chip.innerHTML = `<span>${entry.label}</span><strong>${entry.count}</strong>`;
      categories.appendChild(chip);
    });

    const chartWrap = document.createElement("div");
    chartWrap.className = "historyChartWrap";
    chartWrap.appendChild(createChartCard({
      ...lecture.chart,
      title: "Verlauf"
    }));

    card.append(header, stats, categories, chartWrap);
    lectureOverviewMount.appendChild(card);
  });
}

function renderChartMount(container, chartData, emptyMessage) {
  if (!container) {
    return;
  }

  container.innerHTML = "";
  if (!chartData) {
    container.innerHTML = `<div class="emptyState">${emptyMessage}</div>`;
    return;
  }
  container.appendChild(createChartCard(chartData));
}

function createChartCard(chartData) {
  const card = document.createElement("div");
  card.className = "chartCard";

  const title = document.createElement("h3");
  title.className = "chartTitle";
  title.textContent = chartData.title;
  card.appendChild(title);

  if (chartData.subtitle) {
    const subtitle = document.createElement("p");
    subtitle.className = "chartSubline";
    subtitle.textContent = chartData.subtitle;
    card.appendChild(subtitle);
  }

  const shell = document.createElement("div");
  shell.className = "chartShell";

  const yAxis = document.createElement("div");
  yAxis.className = "yAxis";
  chartData.yAxis.forEach((value) => {
    const span = document.createElement("span");
    span.textContent = String(value);
    yAxis.appendChild(span);
  });

  const body = document.createElement("div");
  body.className = "chartBody";
  const plotFrame = document.createElement("div");
  plotFrame.className = "plotFrame";

  if (chartData.threshold > 0) {
    const thresholdLine = document.createElement("div");
    thresholdLine.className = "threshold";
    const thresholdRatio = chartData.threshold / chartData.maxValue;
    if (thresholdRatio >= 0.78) {
      thresholdLine.classList.add("threshold-high");
    }
    thresholdLine.style.bottom = `${thresholdRatio * 100}%`;
    const thresholdLabel = document.createElement("span");
    thresholdLabel.textContent = `Lost-Strom ab ${chartData.threshold}`;
    thresholdLine.appendChild(thresholdLabel);
    plotFrame.appendChild(thresholdLine);
  }

  const barGrid = document.createElement("div");
  barGrid.className = "barGrid";
  barGrid.style.setProperty("--segments", chartData.segments.length);

  chartData.segments.forEach((segment) => {
    const slot = document.createElement("div");
    slot.className = "barSlot";

    const bar = document.createElement("div");
    bar.className = "bar";
    if (segment.isLive) {
      bar.classList.add("liveBar");
    }
    if (segment.isStorm) {
      bar.classList.add("stormBar");
    }
    bar.style.height = `${segment.value === 0 ? 2 : (segment.value / chartData.maxValue) * 100}%`;

    const valueBadge = document.createElement("span");
    valueBadge.className = "barValue";
    valueBadge.textContent = String(segment.value);
    bar.appendChild(valueBadge);

    if (segment.isStorm) {
      const stormBadge = document.createElement("span");
      stormBadge.className = "stormBadge";
      stormBadge.textContent = "kritisch";
      bar.appendChild(stormBadge);
    }

    slot.appendChild(bar);
    barGrid.appendChild(slot);
  });

  plotFrame.appendChild(barGrid);

  const xAxis = document.createElement("div");
  xAxis.className = "xAxis";
  xAxis.style.setProperty("--segments", chartData.segments.length);

  chartData.segments.forEach((segment) => {
    const tick = document.createElement("div");
    tick.className = "tick";
    if (segment.isLive) {
      tick.classList.add("liveTick");
    }

    const mark = document.createElement("span");
    mark.className = "tickMark";
    const label = document.createElement("span");
    label.className = "tickLabel";
    label.textContent = segment.label;

    tick.append(mark, label);
    xAxis.appendChild(tick);
  });

  body.append(plotFrame, xAxis);
  shell.append(yAxis, body);
  card.appendChild(shell);

  return card;
}

function formatClock(isoString) {
  if (!isoString) {
    return "--:--";
  }

  return new Date(isoString).toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Berlin"
  });
}

function formatDateTimeRange(startIso, endIso) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const date = start.toLocaleDateString("de-DE", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Europe/Berlin"
  });
  const endDate = end.toLocaleDateString("de-DE", {
    weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin"
  });
  return `${date} ${formatClock(start)} – ${endDate === date ? "" : `${endDate} `}${formatClock(end)}`;
}
