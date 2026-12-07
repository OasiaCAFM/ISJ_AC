
const API_BASE =
  "https://aa4n14mvah.execute-api.ap-northeast-1.amazonaws.com";

// CloudFront shared cache TTL (seconds)
const CACHE_TTL_SECONDS = 1800;

// AWS Lambda / Region mapping
const REGIONS = [
  {
    id: "ap-northeast-1",
    name: "Anemone",
    lambda: "Observe_Anemone"
  },
  {
    id: "us-west-2",
    name: "Nemophila",
    lambda: "Observe_Nemophila"
  },
  {
    id: "eu-north-1",
    name: "Sunflower",
    lambda: "Observe_Sunflower"
  },
  {
    id: "sa-east-1",
    name: "Heliotrope",
    lambda: "Observe_Heliotrope"
  },
  {
    id: "us-east-1",
    name: "Calla-lily",
    lambda: "Observe_Calla-lily"
  },
  {
    id: "ap-southeast-2",
    name: "Margaret-Sol",
    lambda: "Observe_Margaret-Sol"
  },
  {
    id: "eu-west-1",
    name: "Margaret-Luna",
    lambda: "Observe_Margaret-Luna"
  },
  {
    id: "eu-central-1",
    name: "Edelweiss",
    lambda: "Observe_Edelweiss"
  }
];

// CloudFront POP city mapping
const POP_CITIES = {
  NRT: "東京・成田",
  HIO: "ポートランド・ヒルズボロ",
  ARN: "ストックホルム",
  GRU: "サンパウロ",
  IAD: "ワシントンD.C.",
  SYD: "シドニー",
  BRU: "ブリュッセル",
  DUB: "ダブリン",
  FRA: "フランクフルト"
};

const runningRegions = new Set();

let observations = [];
let expiryTimer = null;

const listElement =
  document.getElementById("observation-list");

// Escape values before inserting API data into HTML
function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

// Convert POP code to readable city name
function formatPOP(pop) {
  if (!pop) {
    return "--";
  }

  const cityCode = pop.substring(0, 3).toUpperCase();
  const cityName = POP_CITIES[cityCode];

  if (!cityName) {
    return `${escapeHTML(pop)}（${escapeHTML(cityCode)}）`;
  }

  return `${escapeHTML(pop)}（${escapeHTML(cityCode)} / ${escapeHTML(cityName)}）`;
}

// Get the latest observation for a region
function getLatestObservation(regionId) {
  const regionItems = observations.filter(
    item => item.REGION === regionId
  );

  return regionItems.reduce(
    (current, item) => {
      if (!current) return item;

      return new Date(item.measuredAt) >
        new Date(current.measuredAt)
        ? item
        : current;
    },
    null
  );
}

// Calculate remaining cache TTL
function getRemainingTTL(item) {
  if (!item) {
    return null;
  }

  const status = item.cacheStatus || "UNKNOWN";

  // TTL calculation applies only to cached responses
  if (
    status !== "HIT" &&
    status !== "REFRESH_HIT"
  ) {
    return null;
  }

  const measuredAt = new Date(item.measuredAt).getTime();
  const age = Number(item.age);

  // If observation time or Age is unavailable,
  // cache validity cannot be confirmed
  if (
    !Number.isFinite(measuredAt) ||
    item.age === null ||
    item.age === undefined ||
    item.age === "" ||
    !Number.isFinite(age) ||
    age < 0
  ) {
    return null;
  }

  const elapsedSeconds =
    (Date.now() - measuredAt) / 1000;

  const remainingTTL =
    CACHE_TTL_SECONDS - age - elapsedSeconds;

  return remainingTTL;
}

// Determine whether Probe button can be enabled
function canProbe(item) {
  if (!item) {
    return true;
  }

  const status = item.cacheStatus || "UNKNOWN";

  if (
    status === "HIT" ||
    status === "REFRESH_HIT"
  ) {
    const remainingTTL = getRemainingTTL(item);

    // Unknown TTL is treated as expired
    return remainingTTL === null || remainingTTL <= 0;
  }

  return true;
}

// Schedule a render at the next cache expiration
function scheduleExpiryRefresh() {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }

  const now = Date.now();
  let nextExpiry = null;

  for (const region of REGIONS) {
    const item = getLatestObservation(region.id);

    if (!item) continue;

    const status = item.cacheStatus || "UNKNOWN";

    if (
      status !== "HIT" &&
      status !== "REFRESH_HIT"
    ) {
      continue;
    }

    const measuredAt = new Date(item.measuredAt).getTime();
    const age = Number(item.age);

    if (
      !Number.isFinite(measuredAt) ||
      item.age === null ||
      item.age === undefined ||
      item.age === "" ||
      !Number.isFinite(age) ||
      age < 0
    ) {
      continue;
    }

    const expiryTime =
      measuredAt +
      (CACHE_TTL_SECONDS - age) * 1000;

    if (
      expiryTime > now &&
      (nextExpiry === null || expiryTime < nextExpiry)
    ) {
      nextExpiry = expiryTime;
    }
  }

  if (nextExpiry !== null) {
    const delay = Math.max(
      0,
      nextExpiry - Date.now() + 100
    );

    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      render();
    }, delay);
  }
}

// Fetch status from API
async function fetchStatus() {
  try {
    const response = await fetch(
      `${API_BASE}/status`,
      {
        cache: "no-store"
      }
    );

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();

    if (!data.success) {
      throw new Error("API returned failure");
    }

    observations = data.items || [];

    render();

    document.getElementById(
      "connection-status"
    ).textContent = "● Connected";

    document.getElementById(
      "last-updated"
    ).textContent =
      `Last updated: ${new Date().toLocaleString()}`;

  } catch (error) {
    console.error("Status error:", error);

    document.getElementById(
      "connection-status"
    ).textContent = "● Connection Error";
  }
}

// Render all regions
function render() {
  const counts = {
    HIT: 0,
    MISS: 0,
    REFRESH_HIT: 0,
    ERROR: 0
  };

  const rows = REGIONS.map(region => {
    const latest = getLatestObservation(region.id);

    if (!latest) {
      return createEmptyRow(region);
    }

    const status = latest.cacheStatus || "UNKNOWN";

    if (counts[status] !== undefined) {
      counts[status]++;
    }

    return createObservationRow(region, latest);

  }).join("");

  listElement.innerHTML = rows;

  document.getElementById("count-hit").textContent =
    counts.HIT;

  document.getElementById("count-miss").textContent =
    counts.MISS;

  document.getElementById("count-refresh").textContent =
    counts.REFRESH_HIT;

  document.getElementById("count-error").textContent =
    counts.ERROR;

  // Schedule the next TTL expiration update
  scheduleExpiryRefresh();
}

// Create observation row
function createObservationRow(region, item) {
  const status = item.cacheStatus || "UNKNOWN";

  let statusClass = "status-unknown";

  if (status === "HIT") {
    statusClass = "status-hit";
  } else if (status === "MISS") {
    statusClass = "status-miss";
  } else if (status === "REFRESH_HIT") {
    statusClass = "status-refresh";
  } else if (status === "ERROR") {
    statusClass = "status-error";
  }

  const probeEnabled = canProbe(item);
  const running = runningRegions.has(region.id);

  const age = item.age !== undefined && item.age !== null
    ? `${escapeHTML(item.age)}s`
    : "--";

  const responseTime = item.responseTimeMs !== undefined
    ? `${escapeHTML(item.responseTimeMs)} ms`
    : "--";

  const measuredAt = item.measuredAt
    ? escapeHTML(new Date(item.measuredAt).toLocaleString())
    : "--";

  return `
    <tr>
      <td>
        <strong>${escapeHTML(region.name)}</strong><br>
        <small>${escapeHTML(region.lambda)}</small><br>
        <small>${escapeHTML(region.id)}</small>
      </td>

      <td>${formatPOP(item.POP)}</td>

      <td>
        <span class="status ${statusClass}">
          ${escapeHTML(status)}
        </span>
      </td>

      <td>${escapeHTML(item.statusCode ?? "--")}</td>

      <td>${age}</td>

      <td>${responseTime}</td>

      <td>${measuredAt}</td>

      <td>
        <button
          onclick="runProbe('${region.id}')"
          ${!probeEnabled || running ? "disabled" : ""}
        >
          ${running ? "Running..." : "Probe"}
        </button>
      </td>
    </tr>
  `;
}

// Create row when no observation exists
function createEmptyRow(region) {
  const running = runningRegions.has(region.id);

  return `
    <tr>
      <td>
        <strong>${escapeHTML(region.name)}</strong><br>
        <small>${escapeHTML(region.lambda)}</small><br>
        <small>${escapeHTML(region.id)}</small>
      </td>

      <td>--</td>

      <td>
        <span class="status status-unknown">
          NO DATA
        </span>
      </td>

      <td>--</td>
      <td>--</td>
      <td>--</td>
      <td>--</td>

      <td>
        <button
          onclick="runProbe('${region.id}')"
          ${running ? "disabled" : ""}
        >
          ${running ? "Running..." : "Probe"}
        </button>
      </td>
    </tr>
  `;
}

// Execute Probe Lambda through API Gateway
async function runProbe(region) {
  if (runningRegions.has(region)) {
    return;
  }

  runningRegions.add(region);
  render();

  try {
    const response = await fetch(
      `${API_BASE}/probe/${region}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          jobId: crypto.randomUUID()
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data.error || `HTTP ${response.status}`
      );
    }

    console.log("Probe result:", data);

  } catch (error) {
    console.error("Probe error:", error);
    alert(`Probe failed: ${error.message}`);

  } finally {
    runningRegions.delete(region);

    await fetchStatus();
  }
}

// Initial load
fetchStatus();

// Automatic status refresh every 60 seconds
setInterval(fetchStatus, 60000);
