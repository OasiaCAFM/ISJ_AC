
import {
  LambdaClient,
  InvokeCommand
} from "@aws-sdk/client-lambda";

import {
  DynamoDBClient,
  PutItemCommand,
  UpdateItemCommand
} from "@aws-sdk/client-dynamodb";

import { randomUUID } from "node:crypto";

const ddb = new DynamoDBClient({
  region: process.env.DDB_REGION
});

const TABLE_NAME = process.env.TABLE_NAME;

// 8つのProbe Lambda
const PROBES = [
  { name: "Observe_Anemone", region: "ap-northeast-1" },
  { name: "Observe_Nemophila", region: "us-west-2" },
  { name: "Observe_Sunflower", region: "eu-north-1" },
  { name: "Observe_Heliotrope", region: "sa-east-1" },
  { name: "Observe_Calla-lily", region: "us-east-1" },
  { name: "Observe_Margaret-Sol", region: "ap-southeast-2" },
  { name: "Observe_Margaret-Luna", region: "eu-west-1" },
  { name: "Observe_Edelweiss", region: "eu-central-1" }
];

const lambdaClients = new Map();

function getLambdaClient(region) {
  if (!lambdaClients.has(region)) {
    lambdaClients.set(
      region,
      new LambdaClient({ region })
    );
  }

  return lambdaClients.get(region);
}

export const handler = async (event = {}) => {
  const jobId = randomUUID();
  const startedAt = new Date().toISOString();

  // 1. ジョブを登録
  await ddb.send(new PutItemCommand({
    TableName: TABLE_NAME,
    Item: {
      jobId: { S: jobId },
      status: { S: "STARTING" },
      expectedCount: { N: String(PROBES.length) },
      completedCount: { N: "0" },
      successCount: { N: "0" },
      failedCount: { N: "0" },
      startedAt: { S: startedAt }
    },
    ConditionExpression: "attribute_not_exists(jobId)"
  }));

  // 2. 8リージョンのProbeを非同期起動
  const results = await Promise.allSettled(
    PROBES.map(async (probe) => {
      const client = getLambdaClient(probe.region);

      const result = await client.send(
        new InvokeCommand({
          FunctionName: probe.name,
          InvocationType: "Event",
          Payload: Buffer.from(
            JSON.stringify({ jobId })
          )
        })
      );

      if (result.StatusCode !== 202) {
        throw new Error(
          `Unexpected Invoke status: ${result.StatusCode}`
        );
      }

      return {
        functionName: probe.name,
        region: probe.region,
        accepted: true
      };
    })
  );

  // 3. 起動結果を集計
  const accepted = [];
  const errors = [];

  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      accepted.push(result.value);
    } else {
      errors.push({
        functionName: PROBES[index].name,
        region: PROBES[index].region,
        error: result.reason?.message ?? "Unknown error"
      });
    }
  });

  // 4. ジョブの起動結果を更新
  const status =
    errors.length === 0 ? "RUNNING" : "DISPATCH_PARTIAL";

  const updateExpression = errors.length > 0
    ? "SET #status = :status, dispatchCount = :accepted, dispatchFailedCount = :failed, dispatchErrors = :errors"
    : "SET #status = :status, dispatchCount = :accepted, dispatchFailedCount = :failed";

  const expressionValues = {
    ":status": { S: status },
    ":accepted": { N: String(accepted.length) },
    ":failed": { N: String(errors.length) }
  };

  if (errors.length > 0) {
    expressionValues[":errors"] = {
      L: errors.map(e => ({
        S: `${e.functionName} (${e.region}): ${e.error}`
      }))
    };
  }

  await ddb.send(new UpdateItemCommand({
    TableName: TABLE_NAME,
    Key: {
      jobId: { S: jobId }
    },
    UpdateExpression: updateExpression,
    ExpressionAttributeNames: {
      "#status": "status"
    },
    ExpressionAttributeValues: expressionValues
  }));

  // 5. 呼び出し元へ返す
  return {
    statusCode: errors.length === 0 ? 200 : 207,
    body: JSON.stringify({
      jobId,
      status,
      expectedCount: PROBES.length,
      dispatchCount: accepted.length,
      dispatchFailedCount: errors.length,
      accepted,
      errors
    })
  };
};
