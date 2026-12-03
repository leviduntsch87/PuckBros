// Settings for the game owner.
//
// Account sync: every account's player name, email and stats (never the
// password) are encrypted with ADMIN_PUBLIC_KEY and kept on the same free
// message servers the game uses for online parties. Only admin.html, unlocked
// with the admin key, can read them. ADMIN_KEY_WRAPPED is the matching private
// key, itself locked with the admin key, so it is safe to publish.
// Set SYNC_ACCOUNTS to false to keep accounts only on each device.
export const SYNC_ACCOUNTS = true;
export const ADMIN_PUBLIC_KEY = {"kty": "EC", "crv": "P-256", "x": "KXx65VBEF3iHhUZJY4Dvp10BPeBJOXiHXc-1ZC2I6k4", "y": "t4xYq8Fan0u6t3jia1w3fsUaEkHw6pqBUDegC6h1eTU"};
export const ADMIN_KEY_WRAPPED = {"salt": "6GAq3efFMraWmBaXMG4cjQ==", "iv": "Q+j3eMU6T3PzvEjw", "ct": "WBs/vqKDNcLpzs4wLbrjhBNjxbi47/OC/nQKP7nDGLiEfRK/rSeYqMZBbJgsv8pHXc0E5FhjI6b89sCIvRC7i5g/Z89hM7Gy3WCvlAcAm2JXuTQantcAP0ZZclDG2bHIr3zXxm9V52y6Vx5yEFefGJ7LdPbGUc1TG+scPhbtHGbfa7WtKszYfTa8TMBY+gs/5jqrQ35NG7CI6A==", "iter": 310000};
// Admin edits (tokens, sticks, stats...) reach each player's game as commands
// signed with the admin signing key; games ignore anything not signed by it.
export const ADMIN_SIGN_PUBLIC = {"kty": "EC", "crv": "P-256", "x": "9D9VsYJjtEnAv6Uhnxb8M5o5HA9VWvgD7VbYYEFCtcU", "y": "NhQtA1gGO89Yxbe8lfLjEGlHBMGwl-6JlL5nrvv_ufM"};
export const ADMIN_SIGN_WRAPPED = {"salt": "86GtFjXArjuyLoZMbPxQ9Q==", "iv": "k9wcFYZqSt6ZIbwE", "ct": "bqkR6FIsApENeWmVWdUSt7uHXHJg9Q0kTmn3F1l2qH3ypkg1vf4aw/3DZHh4t37OqWYvhUPTX3V1RUfsp1ozQWhkiGNqtly7aKG5dBUQL3Y8Pi4gNPwbOc01MoFA61FMcoDtsucuQYL0V5RE1kEBgINr2xLPfYaEfuCmsqxGpVrIWt2Jy8U8ojFzbklK1wl7e3UhVIJHhUtGUw==", "iter": 310000};
// the brokers keep one message per account under this topic
export const ACCOUNT_TOPIC = 'puckbros/v1/acct/';
export const COMMAND_TOPIC = 'puckbros/v1/cmd/';
