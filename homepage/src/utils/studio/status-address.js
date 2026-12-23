const WEB = /^https?:\/\//i;

export function statusFallback(serviceItem) {
  const widgets = [serviceItem?.widget, ...(Array.isArray(serviceItem?.widgets) ? serviceItem.widgets : [])];
  const connection = widgets.find((widget) => typeof widget?.url === "string" && WEB.test(widget.url))?.url;
  if (connection) return connection;
  return typeof serviceItem?.href === "string" && WEB.test(serviceItem.href) ? serviceItem.href : undefined;
}
