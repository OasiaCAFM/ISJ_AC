
const API_BASE =
  "https://aa4n14mvah.execute-api.ap-northeast-1.amazonaws.com";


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

const runningRegions = new Set();

let observations = [];

const listElement =
  document.getElementById("observation-list");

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
    const regionItems = observations.filter(
      item => item.REGION === region.id
    );

    // Show the most recently observed POP for each region
    const latest = regionItems.reduce(
      (current, item) => {
        if (!current) return item;

        return new Date(item.measuredAt) >
          new Date(current.measuredAt)
          ? item
          : current;
      },
      null
    );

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

  const canProbe =
    status === "MISS" ||
    status === "ERROR" ||
    status === "UNKNOWN";

  const running = runningRegions.has(region.id);

  const age = item.age !== undefined
    ? `${item.age}s`
    : "--";

  const responseTime = item.responseTimeMs !== undefined
    ? `${item.responseTimeMs} ms`
    : "--";

  const measuredAt = item.measuredAt
    ? new Date(item.measuredAt).toLocaleString()
    : "--";

  return `
    <tr>
      <td>
        <strong>${region.name}</strong><br>
        <small>${region.lambda}</small><br>
        <small>${region.id}</small>
      </td>

      <td>${item.POP || "--"}</td>

      <td>
        <span class="status ${statusClass}">
          ${status}
        </span>
      </td>

      <td>${item.statusCode ?? "--"}</td>

      <td>${age}</td>

      <td>${responseTime}</td>

      <td>${measuredAt}</td>

      <td>
        <button
          onclick="runProbe('${region.id}')"
          ${!canProbe || running ? "disabled" : ""}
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
        <strong>${region.name}</strong><br>
        <small>${region.lambda}</small><br>
        <small>${region.id}</small>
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

// Automatic refresh every 10 seconds
setInterval(fetchStatus, 10000);
