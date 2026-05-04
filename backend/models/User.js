// backend/models/User.js
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, index: true },
    email: { type: String, index: true },
    name: { type: String },

    // SSO pode não ter senha local
    password: { type: String, required: false, default: "" },

    // v12: Papel do usuário. Controla acesso a rotas administrativas
    // (ex: desbloqueio de parcelas suspensas no ExternalErp).
    // Valores: "admin" | "user" (default)
    role: {
      type: String,
      enum: ["admin", "user"],
      default: "user",
      index: true,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("User", schema, "users");
