let unit = "달란트";
export const unitText = text => String(text ?? "").split("달란트").join(unit);
const labels = [];
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
while (walker.nextNode()) {
  const node = walker.currentNode;
  if (node.data.includes("달란트") && !node.parentElement.closest("script,style")) labels.push([node,node.data]);
}
export function applyUnit(value) {
  unit = value || "달란트";
  for (const [node,text] of labels) if(node.isConnected) node.data = unitText(text);
}
