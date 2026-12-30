// One bar per month. The order the reader chose last time is kept.
const order = localStorage.getItem("order") ?? "month";
const months = [["October", 39100], ["November", 44500], ["December", 42800]];
if (order === "total") months.sort((a, b) => b[1] - a[1]);
const top = Math.max(...months.map(([, total]) => total));
for (const [name, total] of months) {
  const bar = document.createElement("div");
  bar.className = "bar";
  bar.style.height = `${(100 * total) / top}%`;
  bar.textContent = `${name} ${total.toLocaleString("en")}`;
  document.getElementById("chart").append(bar);
}
