import { sql } from "drizzle-orm";
import { communityBotBinding, communityMachine } from "../../community-machine-schema";

/**
 * A machine can be connected while the runtime of a bot is not there, so its status alone does not make the bot reachable.
 * Same rule as `hasHealthyRuntime`, without loading the model catalogs that the report carries. Needs both tables in the query.
 */
export const botRuntimeReady = sql<boolean>`EXISTS (
  SELECT 1 FROM json_each(${communityMachine.availableRuntimes}) AS listed
  WHERE CASE WHEN listed.type = 'object'
    THEN json_extract(listed.value, '$.id') = ${communityBotBinding.runtime} AND COALESCE(json_extract(listed.value, '$.status'), 'healthy') <> 'unhealthy'
    ELSE listed.value = ${communityBotBinding.runtime} END
)`.mapWith(Boolean);
