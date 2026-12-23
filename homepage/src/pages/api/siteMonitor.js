import { performance } from "perf_hooks";

import { withAuth } from "utils/auth";
import { getServiceItem } from "utils/config/service-helpers";
import createLogger from "utils/logger";
import { certificateClass, serviceChecksCertificate } from "utils/proxy/certificate-check.mjs";
import { httpProxy } from "utils/proxy/http";
import { statusFallback } from "utils/studio/status-address";

const logger = createLogger("siteMonitor");

export async function siteMonitor(req, res) {
  const { groupName, serviceName } = req.query;
  const serviceItem = await getServiceItem(groupName, serviceName);
  if (!serviceItem) {
    logger.debug(`No service item found for group ${groupName} named ${serviceName}`);
    return res.status(400).send({
      error: "Unable to find service, see log for details.",
    });
  }

  let monitorURL = serviceItem.siteMonitor;
  if (!monitorURL && req.query.fallback === "1") monitorURL = statusFallback(serviceItem);

  if (!monitorURL) {
    logger.debug("No http monitor URL specified");
    return res.status(400).send({
      error: "No http monitor URL given",
    });
  }

  try {
    let startTime = performance.now();
    const checkCertificate = serviceChecksCertificate(serviceItem);
    let [status, , data, headers] = await httpProxy(monitorURL, {
      method: "HEAD",
      cookieJar: false,
      checkCertificate,
    });
    let endTime = performance.now();

    if (status > 403) {
      startTime = performance.now();
      [status, , data, headers] = await httpProxy(monitorURL, { cookieJar: false, checkCertificate });
      endTime = performance.now();
    }

    return res.status(200).json({
      status,
      latency: endTime - startTime,
      ...(headers === null
        ? { reachable: false, ...(certificateClass(data) ? { certificate: certificateClass(data) } : {}) }
        : {}),
    });
  } catch (e) {
    logger.debug("Error attempting http monitor: %s", e);
    return res.status(400).send({
      error: "Error attempting http monitor, see logs.",
    });
  }
}

export default withAuth(siteMonitor);
