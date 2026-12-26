// In development, React lists every value of a changed prop for its performance tracks in the browser tools. For a column with
// millions of rows that takes much longer than drawing it. React leaves it out where this function is missing.
if (import.meta.env.DEV) Reflect.deleteProperty(console, 'timeStamp');
