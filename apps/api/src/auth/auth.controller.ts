import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../common/zod-validation.pipe';
import { AuthService } from './auth.service';
import { AuthUser, CurrentUser, Public } from './decorators';

const RegisterSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.email(),
  password: z.string().min(8).max(200),
  organizationName: z.string().min(1).max(100),
});
const LoginSchema = z.object({ email: z.email(), password: z.string().min(1) });
const ForgotPasswordSchema = z.object({ email: z.email().max(200) });
const ResetPasswordSchema = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200) });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  register(@Body(new ZodPipe(RegisterSchema)) body: z.infer<typeof RegisterSchema>) {
    return this.auth.register(body);
  }

  @Public()
  @Post('login')
  login(@Body(new ZodPipe(LoginSchema)) body: z.infer<typeof LoginSchema>) {
    return this.auth.login(body.email, body.password);
  }

  /** Always 200 with the same message, whether or not the email is registered. */
  @Public()
  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(@Body(new ZodPipe(ForgotPasswordSchema)) body: z.infer<typeof ForgotPasswordSchema>) {
    await this.auth.forgotPassword(body.email);
    return { message: 'If an account exists for that email, a reset link is on its way.' };
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  resetPassword(@Body(new ZodPipe(ResetPasswordSchema)) body: z.infer<typeof ResetPasswordSchema>) {
    return this.auth.resetPassword(body.token, body.password);
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.userId, user.organizationId);
  }
}
