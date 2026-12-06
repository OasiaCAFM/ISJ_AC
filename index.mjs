
import {
  DynamoDBClient,
  PutItemCommand
} from "@aws-sdk/client-dynamodb";

// Environment variables
const TARGET_URL = process.env.TARGET_URL;
const DDB_REGION = process.env.DDB_REGION;
const TABLE_NAME = process.env.TABLE_NAME;

// DynamoDB client
const dynamoDB = new DynamoDBClient({
  region: DDB_REGION
});

export const handler = async (event = {}, context) => {
  const startTime = performance.now();

  const region = process.env.AWS_REGION;
  const jobId = event.jobId || null;

  let pop = "UNKNOWN";
  let observation = {};

  // Validate environment variables
  if (!TARGET_URL || !DDB_REGION || !TABLE_NAME) {
    return response(500, {
      success: false,
      error: "Required environment variables are missing"
    });
  }

  try {
    // Request CloudFront
    const res = await fetch(TARGET_URL, {
      method: "GET",
      signal: AbortSignal.timeout(10000)
    });

    const firstByteMs = performance.now() - startTime;

    // CloudFront response headers
    const xCache = res.headers.get("x-cache") || "";
    pop = res.headers.get("x-amz-cf-pop") || "UNKNOWN";
    const cfId = res.headers.get("x-amz-cf-id");
    const ageHeader = res.headers.get("age");
    const via = res.headers.get("via");
    const cacheControl = res.headers.get("cache-control");

    // Cache status classification
    let cacheStatus = "UNKNOWN";

    if (/^Hit from cloudfront/i.test(xCache)) {
      cacheStatus = "HIT";
    } else if (/^Miss from cloudfront/i.test(xCache)) {
      cacheStatus = "MISS";
    } else if (/^RefreshHit from cloudfront/i.test(xCache)) {
      cacheStatus = "REFRESH_HIT";
    } else if (/^Error from cloudfront/i.test(xCache)) {
      cacheStatus = "ERROR";
    }

    // Read response body
    const body = await res.arrayBuffer();

    const responseTimeMs = performance.now() - startTime;

    const measuredAt = new Date().toISOString();

    observation = {
      REGION: region,
      POP: pop,

      jobId,
      requestId: context?.awsRequestId || null,

      targetUrl: TARGET_URL,

      success: true,
      httpSuccess: res.ok,
      statusCode: res.status,

      cacheStatus,

      xCache,
      cfId,
      age: ageHeader !== null && Number.isFinite(Number(ageHeader))
        ? Number(ageHeader)
        : null,
      via,
      cacheControl,

      contentBytes: body.byteLength,

      firstByteMs: Number(firstByteMs.toFixed(2)),
      responseTimeMs: Number(responseTimeMs.toFixed(2)),

      measuredAt
    };

  } catch (error) {
    // Record failed observations as well
    observation = {
      REGION: region,
      POP: pop,

      jobId,
      requestId: context?.awsRequestId || null,

      targetUrl: TARGET_URL,

      success: false,
      httpSuccess: false,

      cacheStatus: "ERROR",

      error: error.message,

      responseTimeMs: Number(
        (performance.now() - startTime).toFixed(2)
      ),

      measuredAt: new Date().toISOString()
    };
  }

  try {
    // Convert observation to DynamoDB item
    const Item = {};

    for (const [key, value] of Object.entries(observation)) {
      if (value === null || value === undefined) {
        continue;
      }

      if (typeof value === "string") {
        Item[key] = { S: value };
      } else if (typeof value === "number") {
        Item[key] = { N: String(value) };
      } else if (typeof value === "boolean") {
        Item[key] = { BOOL: value };
      }
    }

    // Save latest observation
    await dynamoDB.send(
      new PutItemCommand({
        TableName: TABLE_NAME,
        Item
      })
    );

    return response(200, {
      ...observation,
      savedToDynamoDB: true
    });

  } catch (error) {
    return response(500, {
      success: false,
      error: "Failed to save observation to DynamoDB",
      details: error.message,
      observation
    });
  }
};

function response(statusCode, data) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(data, null, 2)
  };
}
