import { Body, Controller, Get, Post } from '@nestjs/common';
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

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.userId, user.organizationId);
  }
}
