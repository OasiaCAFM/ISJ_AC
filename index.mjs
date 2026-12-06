
import {
  DynamoDBClient,
  PutItemCommand,
  DeleteItemCommand
} from "@aws-sdk/client-dynamodb";

// Environment variables
const TARGET_URL = process.env.TARGET_URL;
const DDB_REGION = process.env.DDB_REGION;
const TABLE_NAME = process.env.TABLE_NAME;
const JOBS_TABLE_NAME = "ObserveJobs";

// Lock settings
const LOCK_DURATION_SECONDS = 60;

// DynamoDB client
const dynamoDB = new DynamoDBClient({
  region: DDB_REGION
});

export const handler = async (event = {}, context) => {
  const startTime = performance.now();

  const region = process.env.AWS_REGION;
  const jobId = event.jobId || null;
  const ownerRequestId = context?.awsRequestId;

  let pop = "UNKNOWN";
  let observation = {};
  let result;
  let lockAcquired = false;

  // Validate environment variables
  if (!TARGET_URL || !DDB_REGION || !TABLE_NAME || !ownerRequestId) {
    return response(500, {
      success: false,
      error: "Required environment variables or request ID are missing"
    });
  }

  const lockId = `LOCK#${region}`;
  const now = Math.floor(Date.now() / 1000);
  const lockExpiresAt = now + LOCK_DURATION_SECONDS;

  // Acquire lock
  try {
    await dynamoDB.send(
      new PutItemCommand({
        TableName: JOBS_TABLE_NAME,
        Item: {
          jobId: { S: lockId },
          ownerRequestId: { S: ownerRequestId },
          lockExpiresAt: { N: String(lockExpiresAt) },
          status: { S: "RUNNING" }
        },
        ConditionExpression:
          "attribute_not_exists(jobId) OR lockExpiresAt < :now",
        ExpressionAttributeValues: {
          ":now": { N: String(now) }
        }
      })
    );

    lockAcquired = true;

  } catch (error) {
    if (error.name === "ConditionalCheckFailedException") {
      return response(409, {
        success: false,
        error: "Probe is already running",
        region,
        lockId,
        retryAfterSeconds: LOCK_DURATION_SECONDS
      });
    }

    return response(500, {
      success: false,
      error: "Failed to acquire lock",
      details: error.message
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

    observation = {
      REGION: region,
      POP: pop,

      jobId,
      requestId: ownerRequestId,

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

      measuredAt: new Date().toISOString()
    };

  } catch (error) {
    // Record failed observations as well
    observation = {
      REGION: region,
      POP: pop,

      jobId,
      requestId: ownerRequestId,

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

    result = response(200, {
      ...observation,
      savedToDynamoDB: true
    });

  } catch (error) {
    result = response(500, {
      success: false,
      error: "Failed to save observation to DynamoDB",
      details: error.message,
      observation
    });
  } finally {
    // Release lock only if this invocation owns it
    if (lockAcquired) {
      try {
        await dynamoDB.send(
          new DeleteItemCommand({
            TableName: JOBS_TABLE_NAME,
            Key: {
              jobId: { S: lockId }
            },
            ConditionExpression: "ownerRequestId = :owner",
            ExpressionAttributeValues: {
              ":owner": { S: ownerRequestId }
            }
          })
        );

      } catch (error) {
        console.error("Failed to release lock:", error);
      }
    }
  }

  return result;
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
