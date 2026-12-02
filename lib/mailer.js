import "dotenv/config";
import nodemailer from "nodemailer";


const emailUser =
    process.env.EMAIL_USER;


const emailAppPassword =
    process.env.EMAIL_APP_PASSWORD;


const frontendUrl =
    process.env.FRONTEND_URL;


if (!emailUser) {
    throw new Error(
        "EMAIL_USER is missing from the .env file."
    );
}


if (!emailAppPassword) {
    throw new Error(
        "EMAIL_APP_PASSWORD is missing from the .env file."
    );
}


if (!frontendUrl) {
    throw new Error(
        "FRONTEND_URL is missing from the .env file."
    );
}


const transporter =
    nodemailer.createTransport({
        service: "gmail",

        auth: {
            user: emailUser,
            pass: emailAppPassword
        }
    });


export async function sendPasswordResetEmail(
    email,
    resetToken,
    baseUrl = null
) {

    const resetLink =
        `${baseUrl || frontendUrl}/index.html?resetToken=${encodeURIComponent(resetToken)}`;


    await transporter.sendMail({
        from: `"GamerHub" <${emailUser}>`,

        to: email,

        subject: "Reset your GamerHub password",

        text: `
You requested a password reset for your GamerHub account.

Open this link to create a new password:

${resetLink}

This link expires in 15 minutes and can only be used once.

If you did not request this password reset, you can ignore this email.
        `.trim(),

        html: `
            <div style="
                margin: 0;
                padding: 40px 20px;
                background: #080b12;
                font-family: Arial, sans-serif;
                color: #ffffff;
            ">

                <div style="
                    max-width: 560px;
                    margin: 0 auto;
                    padding: 32px;
                    background: #151a2a;
                    border-radius: 18px;
                    border: 1px solid #2b3248;
                ">

                    <div style="
                        display: inline-block;
                        padding: 12px 14px;
                        margin-bottom: 22px;
                        border-radius: 12px;
                        background: #7c5cff;
                        font-weight: bold;
                        color: #ffffff;
                    ">
                        GH
                    </div>

                    <h1 style="
                        margin: 0 0 12px;
                        font-size: 26px;
                    ">
                        Reset your GamerHub password
                    </h1>

                    <p style="
                        color: #a8b0c2;
                        line-height: 1.7;
                    ">
                        We received a request to reset the
                        password for your GamerHub account.
                    </p>

                    <p style="
                        color: #a8b0c2;
                        line-height: 1.7;
                    ">
                        Click the button below to create
                        a new password.
                    </p>

                    <a
                        href="${resetLink}"
                        style="
                            display: inline-block;
                            margin: 16px 0 22px;
                            padding: 14px 22px;
                            border-radius: 10px;
                            background: #7c5cff;
                            color: #ffffff;
                            text-decoration: none;
                            font-weight: bold;
                        "
                    >
                        Reset Password
                    </a>

                    <p style="
                        color: #71798c;
                        font-size: 13px;
                        line-height: 1.6;
                    ">
                        This link expires in 15 minutes
                        and can only be used once.
                    </p>

                    <p style="
                        color: #71798c;
                        font-size: 13px;
                        line-height: 1.6;
                    ">
                        If you did not request this reset,
                        you can safely ignore this email.
                    </p>

                    <hr style="
                        margin: 25px 0;
                        border: none;
                        border-top: 1px solid #2b3248;
                    ">

                    <p style="
                        margin: 0;
                        color: #71798c;
                        font-size: 12px;
                    ">
                        GamerHub — Where gamers connect,
                        compete & belong.
                    </p>

                </div>

            </div>
        `
    });
}


export async function verifyEmailConnection() {

    await transporter.verify();

    return true;
}